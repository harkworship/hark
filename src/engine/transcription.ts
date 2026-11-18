import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import type { AudioLevel } from "@/types"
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
 * A stop also sends it to the backend, which then refuses a start for this id
 * or an earlier one. It counts from the load time, so a reloaded webview
 * starts above the ids the last one used, and its boot stop refuses them.
 */
let session = Date.now()

/**
 * Subscribe to a backend event tagged with the session it came from. An event
 * can still reach the webview after its session stopped, even after the next
 * one started, so any other session is dropped before it touches a store.
 */
export function onSession<T>(event: string, handler: (data: T) => void): () => void {
  return on<{ session: number; data: T }>(event, (tagged) => {
    if (tagged.session === session) handler(tagged.data)
  })
}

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
        // Every event from this session comes back tagged with it.
        session: id,
      })
      if (id === session) transcript.setTranscribing(true)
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

  async stop(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    // The start being stopped may not have reached the backend yet. Sending
    // the id makes the backend refuse it when it does, so the mic stays shut.
    const id = ++session
    try {
      await invoke("stop_transcription", { session: id })
    } catch (e) {
      if (String(e) !== NOT_RUNNING_ERROR) {
        notify.error("Could not stop transcription", { detail: String(e) })
      }
    }
    transcript.setTranscribing(false)
    transcript.setPartial("")
    transcript.setConnectionStatus("disconnected")
  },
}

/** Speech, audio and voice-command events from the backend. */
export function startTranscriptionEvents(): () => void {
  const transcript = () => useTranscriptStore.getState()
  return all([
    onSession("stt_connected", () => transcript().setConnectionStatus("connected")),
    onSession("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    onSession<string | null>("stt_ended", (error) => {
      session++
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      notify.error("Transcription stopped", {
        detail: error ?? "The speech provider closed the connection.",
      })
    }),
    onSession<string>("stt_error", (msg) => {
      transcript().setConnectionStatus("error")
      notify.error("Transcription error", { detail: msg })
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap.
    onSession("audio_source_lost", () => {
      useAudioStore.getState().setSourceLost(true)
      notify.warn("Audio source disconnected", {
        detail: "Waiting for the device to come back…",
        id: "audio-source-status",
      })
    }),
    onSession("audio_source_recovered", () => {
      useAudioStore.getState().setSourceLost(false)
      notify.success("Audio source reconnected", { id: "audio-source-status" })
    }),

    on<AudioLevel>("audio_level", (level) => useAudioStore.getState().setLevel(level)),

    onSession<TranscriptPayload>("transcript_partial", (p) => transcript().setPartial(p.text)),
    onSession<TranscriptPayload>("transcript_final", (p) =>
      transcript().addSegment({
        id: crypto.randomUUID(),
        text: p.text,
        is_final: true,
        confidence: p.confidence,
        words: [],
        timestamp: Date.now(),
      }),
    ),

    // "read in NIV", "switch to ESV". One heard just before a stop can land
    // after it, and must not change the translation.
    onSession<{ abbreviation: string; translation_id: number }>("translation_command", (data) =>
      useBibleStore.getState().setActiveTranslation(data.translation_id),
    ),
  ])
}
