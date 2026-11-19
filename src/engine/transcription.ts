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
 * Bumped by every start, stop and stt_ended, including the stop and start of
 * a mic switch. A start reply that lands after the session already ended (or
 * was stopped) must not mark it running again.
 */
let session = 0

/**
 * Bumped when the operator starts or stops listening, or the provider ends.
 * A mic switch keeps it, so whoever started listening still owns it after.
 */
let run = 0

/**
 * The run that wants the mic on, or null. A stop or an end moves `run` on, so
 * it no longer matches. A start that fails clears it, unless a newer mic was
 * picked while it was starting: then that mic is tried.
 */
let wanted: number | null = null

/** The mic the latest start asked for. */
let device: string | null = null

/** A start or a mic switch is in flight. */
let busy = false

/**
 * Subscribe to a backend event tagged with the session it came from. An event
 * can still reach the webview after its session stopped, even after the next
 * one started, as when a mic switch replaces the capture. Any other session
 * is dropped before it touches a store.
 */
export function onSession<T>(event: string, handler: (data: T) => void): () => void {
  return on<{ session: number; data: T }>(event, (tagged) => {
    if (tagged.session === session) handler(tagged.data)
  })
}

/**
 * Rust replies to a start or a stop with its active translation, and sends it
 * with stt_ended. A voice command's event that arrives after its session ended
 * is dropped, so the picker takes the translation from here instead. A pick
 * made while the reply was on its way is newer, and stays, even one that went
 * back to the translation it started on.
 */
function followTranslation(picks: number, active: unknown): void {
  const bible = useBibleStore.getState()
  if (typeof active !== "number" || bible.translationPicks !== picks) return
  bible.setActiveTranslation(active)
}

/** The picker's revision, for followTranslation. */
const picks = () => useBibleStore.getState().translationPicks

/**
 * Start capture with the current settings. The reply only counts if no stop,
 * end or newer start came in meanwhile.
 */
async function open(): Promise<void> {
  const transcript = useTranscriptStore.getState()
  const id = ++session
  transcript.setConnectionStatus("connecting")

  const settings = useSettingsStore.getState()
  device = settings.audioDeviceId
  const before = picks()
  try {
    const active = await invoke<number>("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: device,
      gain: settings.gain,
      provider: settings.sttProvider,
      logTranscripts: settings.saveTranscripts,
      // Every event from this session comes back tagged with it.
      session: id,
    })
    if (id === session) {
      followTranslation(before, active)
      transcript.setTranscribing(true)
      island.startService()
    }
  } catch (e) {
    if (id !== session) return
    const msg = String(e)
    transcript.setConnectionStatus("error")
    // A newer pick may work where this mic failed, so followMic tries it.
    if (useSettingsStore.getState().audioDeviceId !== device) return
    wanted = null
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else {
      notify.error("Could not start transcription", { detail: msg })
    }
  }
}

/** Stop capture and reset what the island shows about it. */
async function close(): Promise<void> {
  const transcript = useTranscriptStore.getState()
  session++
  const before = picks()
  try {
    followTranslation(before, await invoke<number>("stop_transcription"))
  } catch (e) {
    if (String(e) !== NOT_RUNNING_ERROR) {
      notify.error("Could not stop transcription", { detail: String(e) })
    }
  }
  transcript.setTranscribing(false)
  transcript.setPartial("")
  transcript.setConnectionStatus("disconnected")
  endMicProblem()
}

/**
 * Move the capture to the mic picked in Settings. A pick made while a start
 * or a switch is still in flight is picked up once it settles, so the capture
 * always ends on the last mic picked. That holds when a start fails too: the
 * run still wants the mic on, so the newer pick is tried.
 */
async function followMic(): Promise<void> {
  if (busy) return
  const owner = run
  const wants = () => run === owner && wanted === owner
  const stale = () => wants() && useSettingsStore.getState().audioDeviceId !== device
  if (!stale()) return
  busy = true
  try {
    while (stale()) {
      await close()
      // The operator stopped listening during the stop.
      if (!wants()) return
      await open()
    }
  } finally {
    busy = false
  }
}

export const transcription = {
  /**
   * The current session. Work that waits on the backend checks it afterwards:
   * if it changed, the transcription that work came from has ended.
   */
  session: () => session,

  /**
   * Who started the listening that runs now. It stays the same across a mic
   * switch, and changes when listening is started or stopped.
   */
  run: () => run,

  async start(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    // A second click while one start or a mic switch is in flight would race it.
    if (busy || transcript.isTranscribing || transcript.connectionStatus === "connecting") {
      return
    }
    wanted = ++run
    busy = true
    try {
      await open()
    } finally {
      busy = false
    }
    // The mic may have changed while this start was in flight.
    void followMic()
  },

  async stop(): Promise<void> {
    run++
    await close()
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
    // Settings, as Fix mic asks, restarts it on the new one. A start still in
    // flight follows the pick once it lands.
    useSettingsStore.subscribe((s, prev) => {
      if (s.audioDeviceId !== prev.audioDeviceId) void followMic()
    }),
    onSession("stt_connected", () => transcript().setConnectionStatus("connected")),
    onSession("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    onSession<{ error: string | null; translation_id: number }>("stt_ended", (ended) => {
      const error = ended.error
      session++
      run++
      followTranslation(picks(), ended.translation_id)
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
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
      island.setProblem({
        title: "Hark can't hear the sermon",
        detail: `Check the mic cable or pick another mic. Nothing heard since ${clock()}. Detection is paused.`,
        action: { label: "Fix mic", run: () => openSettings("audio") },
      })
    }),
    onSession("audio_source_recovered", () => {
      useAudioStore.getState().setSourceLost(false)
      island.setProblem(null)
      notify.success("Mic is back")
    }),

    on<AudioLevel>("audio_level", (level) => useAudioStore.getState().setLevel(level)),

    onSession<TranscriptPayload>("transcript_partial", (p) => {
      heardWords()
      transcript().setPartial(p.text)
    }),
    onSession<TranscriptPayload>("transcript_final", (p) => {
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

    // "read in NIV", "switch to ESV". A command from a session already
    // stopped, by a mic switch say, is dropped here. The stop's reply carries
    // the translation it switched to, and so does stt_ended (see followTranslation).
    onSession<{ abbreviation: string; translation_id: number }>("translation_command", (data) =>
      useBibleStore.getState().setActiveTranslation(data.translation_id),
    ),
  ])
}
