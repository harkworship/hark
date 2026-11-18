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

export const transcription = {
  /**
   * The current session. Work that waits on the backend checks it afterwards:
   * if it changed, the transcription that work came from has ended.
   */
  session: () => session,

  async start(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    // A second click while one start is in flight would race it.
    if (transcript.isTranscribing || transcript.connectionStatus === "connecting") return
    const id = ++session
    transcript.setConnectionStatus("connecting")

    const settings = useSettingsStore.getState()
    try {
      await invoke("start_transcription", {
        apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
        deviceId: settings.audioDeviceId,
        gain: settings.gain,
        provider: settings.sttProvider,
        logTranscripts: settings.saveTranscripts,
        // Detection events come back tagged with it.
        session: id,
      })
      if (id === session) {
        transcript.setTranscribing(true)
        island.startService()
      }
    } catch (e) {
      if (id !== session) return
      const msg = String(e)
      transcript.setConnectionStatus("error")
      if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
        useUiStore.getState().setKeyPrompt("deepgram")
      } else {
        notify.error("Could not start transcription", { detail: msg })
      }
    }
  },

  /** Stop and start again, so a changed setting such as the mic takes effect. */
  async restart(): Promise<void> {
    await transcription.stop()
    await transcription.start()
  },

  async stop(): Promise<void> {
    const transcript = useTranscriptStore.getState()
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
 * Words arriving prove the provider is back. Whisper reports a failed chunk
 * and carries on, and Deepgram falls back to REST once its reconnects run
 * out, and neither sends stt_connected again.
 */
function heardWords(): void {
  const t = useTranscriptStore.getState()
  if (
    t.isTranscribing &&
    (t.connectionStatus === "error" || t.connectionStatus === "disconnected")
  ) {
    t.setConnectionStatus("connected")
  }
}

/** Speech, audio and voice-command events from the backend. */
export function startTranscriptionEvents(): () => void {
  const transcript = () => useTranscriptStore.getState()
  return all([
    // Listening uses the mic chosen when it started. Picking another one in
    // Settings, as Fix mic asks, restarts it on the new one.
    useSettingsStore.subscribe((s, prev) => {
      if (s.audioDeviceId !== prev.audioDeviceId && transcript().isTranscribing) {
        void transcription.restart()
      }
    }),
    on("stt_connected", () => transcript().setConnectionStatus("connected")),
    on("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    on<string | null>("stt_ended", (error) => {
      session++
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

    on<TranscriptPayload>("transcript_partial", (p) => {
      heardWords()
      transcript().setPartial(p.text)
    }),
    on<TranscriptPayload>("transcript_final", (p) => {
      heardWords()
      transcript().addSegment({
        id: crypto.randomUUID(),
        text: p.text,
        is_final: true,
        confidence: p.confidence,
        words: [],
        timestamp: Date.now(),
      })
    }),

    // "read in NIV", "switch to ESV"
    on<{ abbreviation: string; translation_id: number }>("translation_command", (data) =>
      useBibleStore.getState().setActiveTranslation(data.translation_id),
    ),
  ])
}
