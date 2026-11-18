import { create } from "zustand"
import { transcription } from "@/engine/transcription"
import { refreshDevices } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * First launch setup: choose a mic, connect speech recognition, then start
 * listening. A fresh install has no mic chosen and no Deepgram key, so it
 * starts with `setupDone` off. Settings hydration turns it on for a copy of
 * Hark that already has either, and finishing setup turns it on for good.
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
}

const START: SetupState = {
  choosingMic: false,
  micChosen: false,
  offline: false,
  hidden: false,
  finished: false,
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
    useSetup.setState({ offline: true })
  },

  hide() {
    useSetup.setState({ hidden: true, choosingMic: false })
  },

  /** Step 3: speech goes to the service set up in step 2, and Hark starts listening. */
  finish() {
    const settings = useSettingsStore.getState()
    if (!useSetup.getState().offline && settings.deepgramApiKey) settings.setSttProvider("deepgram")
    settings.setSetupDone(true)
    useSetup.setState({ choosingMic: false, finished: true })
    void transcription.start()
  },

  /** Back to the start, for tests. */
  reset() {
    useSetup.setState(START)
  },
}
