import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore, type ActiveTranslation } from "@/stores/bible-store"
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
 * The session whose provider said it is ready, with stt_connected or with
 * words. Whisper replies to the start before its model loads, so the reply
 * alone does not mean listening began.
 */
let readySession = 0

/** The provider is ready, so listening began. The service clock starts here. */
function ready(): void {
  readySession = session
  island.startService()
}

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
 * is dropped, so the picker takes the translation from here instead. Each one
 * carries a revision, and only one newer than the last applied counts, so a
 * late reply never undoes a newer pick or voice command.
 */
function followTranslation(active: ActiveTranslation | null | undefined): void {
  if (typeof active?.revision === "number") useBibleStore.getState().followTranslation(active)
}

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
  try {
    const active = await invoke<ActiveTranslation>("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: device,
      gain: settings.gain,
      provider: settings.sttProvider,
      logTranscripts: settings.saveTranscripts,
      // Every event from this session comes back tagged with it.
      session: id,
    })
    if (id === session) {
      followTranslation(active)
      transcript.setTranscribing(true)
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
  try {
    // A session that just ended on its own replies too: its stt_ended is
    // dropped from here on, so this is what brings a voice command's translation.
    followTranslation(await invoke<ActiveTranslation>("stop_transcription"))
  } catch (e) {
    notify.error("Could not stop transcription", { detail: String(e) })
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
  ready()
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
    onSession("stt_connected", () => {
      ready()
      transcript().setConnectionStatus("connected")
    }),
    onSession("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    // Before it was ready, listening never began, so the start failed.
    onSession<ActiveTranslation & { error: string | null }>("stt_ended", (ended) => {
      const error = ended.error
      const began = readySession === session
      session++
      run++
      followTranslation(ended)
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      if (began) {
        notify.error("Transcription stopped", {
          detail: error ?? "The speech provider closed the connection.",
        })
      } else {
        notify.error("Could not start transcription", {
          detail: error ?? "The speech provider stopped before it was ready.",
        })
      }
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
      island.fixProblem("Mic is back")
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
    onSession<ActiveTranslation & { abbreviation: string }>(
      "translation_command",
      followTranslation,
    ),
  ])
}
