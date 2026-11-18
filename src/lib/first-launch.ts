import { create } from "zustand"
import { transcription } from "@/engine/transcription"
import { refreshDevices } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/**
 * First launch setup: choose a mic, connect speech recognition, then start
 * listening. A fresh install has no mic chosen and no Deepgram key, so it
 * starts with `setupDone` off. Settings hydration turns it on for a copy of
 * Hark that had either before setup existed. Setup is done for good once
 * Start listening has Hark listening.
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

/** The backend's reason for not listening, said for the operator. */
function startError(error: string | null): string {
  if (error?.includes("Whisper model not found")) {
    return "Speech on this computer isn't included in this copy of Hark. Use a Deepgram key instead."
  }
  return `Hark couldn't start listening. ${error ?? "Try again."}`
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

  /** Close the mic list without choosing, as when the tour starts. */
  leaveMic() {
    useSetup.setState({ choosingMic: false })
  },

  hide() {
    useSetup.setState({ hidden: true, choosingMic: false })
  },

  /**
   * Step 3: speech goes to the service set up in step 2, and Hark starts
   * listening. Setup is done only once it is listening. If it can't start,
   * the card stays with the reason.
   */
  async finish() {
    if (useSetup.getState().starting) return
    const settings = useSettingsStore.getState()
    if (!useSetup.getState().offline && settings.deepgramApiKey) settings.setSttProvider("deepgram")
    useSetup.setState({ starting: true, error: null })
    const error = await transcription.start()
    if (useTranscriptStore.getState().isTranscribing) {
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
