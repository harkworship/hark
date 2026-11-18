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

/** Callers of `connected`, each told once the session connects or ends. */
let waiting: Array<{ id: number; answer: (error: string | null) => void }> = []

/** Tell the current session's waiters it connected (null) or why it ended. */
function answerWaiting(error: string | null): void {
  const mine = waiting.filter((w) => w.id === session)
  waiting = waiting.filter((w) => w.id !== session)
  for (const w of mine) w.answer(error)
}

const PROVIDER_CLOSED = "The speech provider closed the connection."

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
   * it couldn't start, or null.
   */
  start: (): Promise<string | null> => begin(false),

  /** Start listening for Test mic only. See `testOnly`. */
  startTest: (): Promise<string | null> => begin(true),

  /**
   * Waits for the running session's provider to say it is connected, which
   * is the backend's stt_connected event. The start command returns before
   * that, so a Deepgram socket can still fail afterwards. Resolves to null
   * once connected, or to why the session ended first.
   */
  connected(): Promise<string | null> {
    const t = useTranscriptStore.getState()
    if (!t.isTranscribing) return Promise.resolve(PROVIDER_CLOSED)
    if (t.connectionStatus === "connected") return Promise.resolve(null)
    return new Promise((answer) => waiting.push({ id: session, answer }))
  },

  async stop(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    answerWaiting("Listening was stopped.")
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
async function begin(test: boolean): Promise<string | null> {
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
    }
  } catch (e) {
    if (id !== session) return null
    const msg = String(e)
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else {
      notify.error("Could not start transcription", { detail: msg })
    }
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
      answerWaiting(null)
    }),
    on("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    on<string | null>("stt_ended", (error) => {
      answerWaiting(error ?? PROVIDER_CLOSED)
      session++
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      notify.error("Transcription stopped", { detail: error ?? PROVIDER_CLOSED })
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
