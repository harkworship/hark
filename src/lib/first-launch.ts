import { create } from "zustand"
import { notify } from "@/engine/notify"
import { transcription } from "@/engine/transcription"
import { refreshDevices } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/**
 * First launch setup: choose a mic, connect speech recognition, then start
 * listening. A fresh install has no mic chosen and no Deepgram key, so it
 * starts with `setupDone` off. Settings hydration turns it on for a copy of
 * Hark that had either before setup existed. Setup is done for good the
 * first time Hark really listens, from here or from anywhere else: the speech
 * service connected and the mic sent audio (see `transcription.ready`).
 */
interface SetupState {
  /** Step 1 is open, with the mic list and the level bar. */
  choosingMic: boolean
  /** Step 1 is done. */
  micChosen: boolean
  /** Step 2 was done by choosing speech on this computer instead of a key. */
  offline: boolean
  /** Put away until Hark next starts. */
  hidden: boolean
  /** Setup was finished in this session, so the tour can be offered. */
  finished: boolean
  /** Start listening was pressed and Hark is starting. */
  starting: boolean
  /** Why Hark couldn't start listening, said for the operator. */
  error: string | null
}

const START: SetupState = {
  choosingMic: false,
  micChosen: false,
  offline: false,
  hidden: false,
  finished: false,
  starting: false,
  error: null,
}

export const useSetup = create<SetupState>(() => START)

/** Setup shows until it is done, unless it was put away for now. */
export function setupShowing(): boolean {
  return !useSettingsStore.getState().setupDone && !useSetup.getState().hidden
}

/** The tour is offered once, right after setup is finished. */
export function tourOffer(setupDone: boolean, tourOffered: boolean, finished: boolean): boolean {
  return setupDone && finished && !tourOffered
}

/** Step 2 is done once a Deepgram key passed its check, or speech runs on this computer. */
export function speechReady(deepgramApiKey: string | null, offline: boolean): boolean {
  return deepgramApiKey !== null || offline
}

/**
 * How long Start listening waits for Hark to be listening. Deepgram tries
 * five times, a second apart, before it gives up on its own.
 */
export const CONNECT_WAIT_MS = 20_000

/** Whisper loads its model first, which takes longer on a slow computer. */
export const WHISPER_WAIT_MS = 60_000

const NO_ANSWER = "The speech service didn't connect. Check the internet connection and try again."
const NO_MODEL =
  "Speech on this computer didn't get ready in time. Try again, or use a Deepgram key."
const NO_AUDIO =
  "Hark didn't get any sound from the microphone. Check that it's plugged in and not muted, or choose another."

/** The backend's reason for not listening, said for the operator. */
function startError(error: string | null): string {
  if (error?.includes("Whisper model not found")) {
    return "Speech on this computer isn't included in this copy of Hark. Use a Deepgram key instead."
  }
  return `Hark couldn't start listening. ${error ?? "Try again."}`
}

/**
 * Null once Hark is listening, or why it isn't. A session that fails or
 * doesn't get ready in time is stopped, so the mic isn't left on behind the
 * card.
 */
async function readyInTime(whisper: boolean, origin: number): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const wait = whisper ? WHISPER_WAIT_MS : CONNECT_WAIT_MS
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), wait)))
  const answer = await Promise.race([transcription.ready(), late])
  clearTimeout(timer)
  if (answer === null) return null
  const why =
    answer !== "late"
      ? answer
      : transcription.waitingForMic()
        ? NO_AUDIO
        : whisper
          ? NO_MODEL
          : NO_ANSWER
  // Only the session Setup started. One the operator started since, from the
  // island say, is theirs.
  if (useTranscriptStore.getState().isTranscribing && transcription.origin() === origin) {
    await transcription.stop()
  }
  // The card is hidden, so nobody reads the reason there. The engine says the
  // other failures itself once the card lets go of them (see `hide`).
  if (answer === "late" && useSetup.getState().hidden) {
    notify.error("Hark did not start listening", { detail: why })
  }
  return why
}

export const setup = {
  chooseMic() {
    useSetup.setState({ choosingMic: true })
    void refreshDevices()
  },

  keepMic() {
    useSetup.setState({ choosingMic: false, micChosen: true })
  },

  /** Whisper needs no key, so it also completes step 2. */
  useOffline() {
    useSettingsStore.getState().setSttProvider("whisper")
    useSetup.setState({ offline: true, error: null })
  },

  /** Back to step 2 with a key, as when Whisper isn't in this copy of Hark. */
  useKey() {
    useSetup.setState({ offline: false, error: null })
  },

  /** Close the mic list without choosing. The tour does this when it starts. */
  leaveMic() {
    useSetup.setState({ choosingMic: false })
  },

  hide() {
    useSetup.setState({ hidden: true, choosingMic: false })
    // A start still out can no longer say its failure on the card.
    transcription.releaseErrors()
  },

  /**
   * Step 3: speech goes to the service set up in step 2, and Hark starts
   * listening. The start command returns before the speech service connects
   * and before the mic sends audio, so setup waits for both. Setup is done
   * only then. If it can't start, or the service or the mic fails or doesn't
   * answer first, the card stays with the reason, said there and only there.
   */
  async finish() {
    if (useSetup.getState().starting) return
    const settings = useSettingsStore.getState()
    if (!useSetup.getState().offline && settings.deepgramApiKey) settings.setSttProvider("deepgram")
    useSetup.setState({ starting: true, error: null })
    await transcription.start({ ownErrors: true })
    let error: string | null
    if (useTranscriptStore.getState().isTranscribing) {
      error = await readyInTime(
        useSettingsStore.getState().sttProvider === "whisper",
        transcription.origin(),
      )
    } else error = transcription.refusal() ?? "Try again."
    if (error === null) {
      useSettingsStore.getState().setSetupDone(true)
      useSetup.setState({ starting: false, choosingMic: false, finished: true })
    } else {
      useSetup.setState({ starting: false, error: startError(error) })
    }
  },

  /** Back to the start, for tests. */
  reset() {
    useSetup.setState(START)
  },
}
