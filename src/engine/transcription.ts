import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { translationVersion, useBibleStore } from "@/stores/bible-store"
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

/** The stop waiting on the backend. A second Stop click joins it. */
let stopping: Promise<void> | null = null

/** The id of the last start. A stop reply only applies if no start came after it. */
let lastStart = 0

/**
 * The session whose mic levels the meter shows. The capture can send a level
 * after a stop, and the meter would stay lit as if the mic were open, so a
 * level only counts while its session is still the current one.
 */
let metered: number | null = null

/** Stop showing levels and drop the meter to zero. */
function quietMeter(): void {
  metered = null
  useAudioStore.getState().setLevel({ rms: 0, peak: 0 })
}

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
    // A second start while one is in flight would take a new id, and the
    // backend, still running the first, would refuse it. The pending flag is
    // checked, not the status: stt_connected can land before the reply.
    if (transcript.isTranscribing || transcript.isStarting) return
    const id = ++session
    lastStart = id
    metered = id
    transcript.setStarting(true)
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
      if (id !== session) return
      transcript.setTranscribing(true)
      transcript.setStarting(false)
    } catch (e) {
      if (id !== session) return
      transcript.setStarting(false)
      quietMeter()
      const msg = String(e)
      transcript.setConnectionStatus("error")
      if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
        useUiStore.getState().setKeyPrompt("deepgram")
      } else {
        notify.error("Could not start transcription", { detail: msg })
      }
    }
  },

  stop(): Promise<void> {
    stopping ??= stopSession().finally(() => {
      stopping = null
    })
    return stopping
  },
}

async function stopSession(): Promise<void> {
  // The start being stopped may not have reached the backend yet. Sending
  // the id makes the backend refuse it when it does, so the mic stays shut.
  const id = ++session
  quietMeter()
  // A translation picked while the stop is out is newer than its reply.
  const translationAtStop = translationVersion()
  let translation: number | null = null
  let error: string | null = null
  try {
    translation = await invoke<number>("stop_transcription", { session: id })
  } catch (e) {
    error = String(e)
  }
  // A start after this stop owns the session now. Its UI and translation are
  // not this reply's to change.
  if (lastStart > id) return
  // A spoken switch the backend made before the stop may not have reached
  // here, and its event is dropped now. The reply carries the translation
  // the backend ended with, so reading mode and the panel agree. A change
  // made here since the stop was sent has also reached the backend, so it wins.
  if (
    translation !== null &&
    translationVersion() === translationAtStop &&
    useBibleStore.getState().activeTranslationId !== translation
  ) {
    useBibleStore.getState().setActiveTranslation(translation)
  }
  // stt_ended came in while the stop ran. It already set the state and told
  // the operator why.
  if (id !== session) return
  if (error !== null && error !== NOT_RUNNING_ERROR) {
    notify.error("Could not stop transcription", { detail: error })
  }
  const transcript = useTranscriptStore.getState()
  transcript.setTranscribing(false)
  transcript.setStarting(false)
  transcript.setPartial("")
  transcript.setConnectionStatus("disconnected")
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
      quietMeter()
      const t = transcript()
      t.setTranscribing(false)
      t.setStarting(false)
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

    // Levels are tagged too: one from the last capture can land after a
    // quick restart, and the meter would light before this mic sends any.
    onSession<AudioLevel>("audio_level", (level) => {
      if (metered === session) useAudioStore.getState().setLevel(level)
    }),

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

    // "read in NIV", "switch to ESV". One from a stopped session is dropped
    // here; the stop reply carries the translation the backend kept.
    onSession<{ abbreviation: string; translation_id: number }>("translation_command", (data) =>
      useBibleStore.getState().setActiveTranslation(data.translation_id),
    ),
  ])
}
