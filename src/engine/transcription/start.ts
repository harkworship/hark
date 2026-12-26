import { invoke } from "@tauri-apps/api/core"
import type { ActiveTranslation } from "@/stores/bible-store"
import { closeMicTest } from "@/stores/mic-test-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { notify } from "../notify"
import { answerIfReady, failure, STARTING, STOP_UNCONFIRMED, STOPPED } from "./failures"
import {
  followTranslation,
  isListening,
  isTest,
  quietMeter,
  run,
  settle,
  START_FAILED,
} from "./run"
import { halt, stopFailed, stops, unconfirmed } from "./stop"
import { practices, tests, words } from "./words"

const MISSING_DEEPGRAM_KEY_MARKER = "No Deepgram API key"

/**
 * How a start ended. "held": it never went out. "sent": it went out, and the
 * backend took it or a stop or start since made its reply moot. "refused":
 * the backend turned it down, so nothing is listening.
 */
export type StartResult = "held" | "sent" | "refused"

/**
 * Asked when a start fails: was it on a mic choice that has changed since? If
 * so it takes the failure over, starts again on the mic chosen now, and the
 * start reports "held" with no notice. The mic watch sets it.
 */
let supersededStart: ((test: boolean) => boolean) | null = null

/** See `transcription.onSupersededStart`. */
export function onSupersededStart(takeOver: (test: boolean) => boolean): () => void {
  supersededStart = takeOver
  return () => {
    if (supersededStart === takeOver) supersededStart = null
  }
}

/** Start a session, for the service or for Test mic. See `StartResult`. */
export async function begin(
  kind: "service" | "test" | "resume",
  ownErrors = false,
  practice = false,
): Promise<StartResult> {
  const test = kind === "test"
  failure.refusal = null
  // The backend may still be listening after a failed stop. Try stopping again first.
  if (unconfirmed()) {
    if (test) closeMicTest()
    stopFailed()
    if (ownErrors) failure.refusal = STOP_UNCONFIRMED
    return "held"
  }
  if (isListening()) {
    // A second click while one start is in flight would race it.
    if (test || !isTest()) {
      if (ownErrors) failure.refusal = STARTING
      return "held"
    }
    await halt({ byHand: true })
    if (isListening()) {
      if (ownErrors) failure.refusal = STARTING
      return "held"
    }
  }
  // The service takes over from Test mic, which closes and takes its words with it.
  if (kind === "service") closeMicTest()
  const transcript = useTranscriptStore.getState()
  const id = ++run.session
  if (!test) run.byHand = false
  run.testSession = test ? id : null
  failure.ownedFor = ownErrors ? id : null
  if (ownErrors) {
    failure.ownStart = id
    failure.own = null
  }
  if (test) tests.add(id)
  if (kind !== "resume") {
    run.origin = id
    run.practiceFrom = practice ? id : null
    failure.reportedFor = null
    failure.last = null
  }
  if (run.practiceFrom === run.origin) {
    practices.add(id)
    words.showPractice = true
  }
  run.pending = id
  run.metered = id
  transcript.setStarting(true)
  transcript.setConnectionStatus("connecting")

  // A stop still out goes first. Otherwise this start could find the old
  // session still running. A stop or a newer start while it waits ends it.
  while (stops.size > 0) await Promise.all(stops)
  if (id !== run.session || unconfirmed()) {
    settle(id)
    // The stop it waited for failed, so this start does not go out.
    if (id === run.session) {
      transcript.setConnectionStatus("disconnected")
      if (test) closeMicTest()
    }
    // A second service start is held while this one waits, so only a stop
    // can have ended it.
    if (ownErrors) failure.refusal = id === run.session ? STOP_UNCONFIRMED : STOPPED
    return "held"
  }

  const settings = useSettingsStore.getState()
  run.device = settings.audioDeviceId
  run.provider = settings.sttProvider
  try {
    const active = await invoke<ActiveTranslation>("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: settings.audioDeviceId,
      gain: settings.gain,
      provider: settings.sttProvider,
      // Practice is the operator trying Hark out, not a sermon, so it isn't saved.
      logTranscripts: settings.saveTranscripts && !test && run.practiceFrom !== run.origin,
      // A test only shows words: no voice commands, detection or reading mode.
      test,
      // Practice detects verses but never switches the Bible by voice. A
      // new mic carries it on.
      practice: run.practiceFrom === run.origin,
      // Every event from this session comes back tagged with it.
      session: id,
    })
    if (id === run.session) {
      followTranslation(active)
      // The service clock waits for the provider (see `ready`). Listening is
      // marked before the start settles, so the mic watch still sees a start
      // that was on its way when the mic changed.
      transcript.setTranscribing(true)
      answerIfReady()
    }
    settle(id)
  } catch (e) {
    settle(id)
    if (id !== run.session) return "sent"
    quietMeter()
    const msg = String(e)
    // The mic it opened is not the one chosen now, which gets its own try.
    // A missing key fails the same on any mic. A caller that owns its errors
    // says this one itself.
    if (!ownErrors && !msg.includes(MISSING_DEEPGRAM_KEY_MARKER) && supersededStart?.(test)) {
      transcript.setConnectionStatus("disconnected")
      failure.ownedFor = null
      return "held"
    }
    // Nothing is listening, so a test opened while this start was on its way has nothing to show.
    closeMicTest()
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else if (failure.ownedFor !== id) {
      notify.error("Couldn't start transcription", { detail: msg, id: START_FAILED })
    }
    failure.ownedFor = null
    failure.refusal = msg
    return "refused"
  }
  return "sent"
}
