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

const NOT_RUNNING_ERROR = "Transcription is not running"
const MISSING_DEEPGRAM_KEY_MARKER = "No Deepgram API key"

/**
 * Bumped by every start, stop and stt_ended, including the stop and start of
 * a mic switch. A start reply that lands after the session already ended (or
 * was stopped) must not mark it running again. A stop also sends it to the
 * backend, which then refuses a start for this id or an earlier one. It counts
 * from the load time, so a reloaded webview starts above the ids the last one
 * used, and its boot stop refuses them.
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
  lastStart = id
  metered = id
  transcript.setStarting(true)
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
      transcript.setStarting(false)
    }
  } catch (e) {
    if (id !== session) return
    transcript.setStarting(false)
    quietMeter()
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
  // The start being stopped may not have reached the backend yet. Sending the
  // id makes the backend refuse it when it does, so the mic stays shut.
  const id = ++session
  quietMeter()
  let error: string | null = null
  try {
    // A session that just ended on its own replies too: its stt_ended is
    // dropped from here on, so this is what brings a voice command's translation.
    followTranslation(await invoke<ActiveTranslation>("stop_transcription", { session: id }))
  } catch (e) {
    error = String(e)
  }
  // A start after this stop owns the session now. Its state is not this
  // reply's to change.
  if (lastStart > id) return
  if (error !== null && error !== NOT_RUNNING_ERROR) {
    notify.error("Could not stop transcription", { detail: error })
  }
  transcript.setTranscribing(false)
  transcript.setStarting(false)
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
    // The busy flag is checked, not the status: stt_connected can land before
    // the reply, and a second start would take a new id the backend, still
    // running the first, would refuse.
    if (busy || transcript.isTranscribing || transcript.isStarting) {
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

  stop(): Promise<void> {
    run++
    // A second Stop click joins the stop already out.
    stopping ??= close().finally(() => {
      stopping = null
    })
    return stopping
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
      quietMeter()
      followTranslation(ended)
      const t = transcript()
      t.setTranscribing(false)
      t.setStarting(false)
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

    // Levels are tagged too: one from the last capture can land after a
    // quick restart, and the meter would light before this mic sends any.
    onSession<AudioLevel>("audio_level", (level) => {
      if (metered === session) useAudioStore.getState().setLevel(level)
    }),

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
