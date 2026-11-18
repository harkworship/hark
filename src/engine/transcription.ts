import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
import { closeMicTest } from "@/stores/mic-test-store"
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

/** A session that carries on the service after a mic change. */
let resumedSession: number | null = null

/** The session the service started in, which a mic change carries on. */
let origin = 0

/** The session whose start is waiting on the backend. */
let pending: number | null = null

/** The mic the current session asked the backend to open. */
let device: string | null = null

/**
 * Test mic's listening ended and nothing has started since. Words the
 * backend heard before it stopped can still arrive. They belong to the test,
 * so they are dropped and never reach the service transcript.
 */
let testEnded = false

/** The current session is a test and is ending now. */
function endingTest(): void {
  if (transcription.testOnly()) testEnded = true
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
   * Listening, or a start is on its way. The provider can report it is
   * connected before the start returns, so this does not go by that status.
   */
  listening: () => useTranscriptStore.getState().isTranscribing || pending === session,

  /** The mic the current session opened, or is opening. Null is the system default. */
  device: () => device,

  /**
   * Start listening for the service. While Test mic is listening, its
   * session stops and a full one starts.
   */
  start: (): Promise<void> => begin("service"),

  /** Start listening for Test mic only. See `testOnly`. */
  startTest: (): Promise<void> => begin("test"),

  /** Start listening for the service again on a new mic. See `resumed`. */
  resume: (): Promise<void> => begin("resume"),

  async stop(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    endingTest()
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
async function begin(kind: "service" | "test" | "resume"): Promise<void> {
  const test = kind === "test"
  if (transcription.listening()) {
    // A second click while one start is in flight would race it.
    if (test || !transcription.testOnly()) return
    await transcription.stop()
    if (transcription.listening()) return
  }
  // The service takes over from Test mic, which closes and takes its words with it.
  if (kind === "service") closeMicTest()
  const transcript = useTranscriptStore.getState()
  const id = ++session
  testSession = test ? id : null
  resumedSession = kind === "resume" ? id : null
  if (kind !== "resume") origin = id
  pending = id
  transcript.setConnectionStatus("connecting")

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
      testEnded = false
      transcript.setTranscribing(true)
      if (!test) island.startService()
    }
  } catch (e) {
    if (pending === id) pending = null
    if (id !== session) return
    const msg = String(e)
    // Nothing is listening, so a test opened while this start was on its way has nothing to show.
    closeMicTest()
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else {
      notify.error("Could not start transcription", { detail: msg })
    }
  }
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
    on("stt_connected", () => transcript().setConnectionStatus("connected")),
    on("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    on<string | null>("stt_ended", (error) => {
      endingTest()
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
    on<string>("stt_error", (msg) => {
      transcript().setConnectionStatus("error")
      notify.error("Transcription error", { detail: msg })
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap.
    on("audio_source_lost", () => {
      useAudioStore.getState().setSourceLost(true)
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
    }),

    on<AudioLevel>("audio_level", (level) => useAudioStore.getState().setLevel(level)),

    // Words carry no session yet. Any that come after a test ended are the test's.
    on<TranscriptPayload>("transcript_partial", (p) => {
      if (!testEnded) transcript().setPartial(p.text)
    }),
    on<TranscriptPayload>("transcript_final", (p) => {
      if (testEnded) return
      transcript().addSegment({
        id: crypto.randomUUID(),
        text: p.text,
        is_final: true,
        confidence: p.confidence,
        words: [],
        timestamp: Date.now(),
      })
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
