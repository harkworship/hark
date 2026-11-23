import { create } from "zustand"
import { notify } from "@/engine/notify"
import { transcription } from "@/engine/transcription"
import { refreshDevices } from "@/lib/settings-dialog"
import { useDetectionStore } from "@/stores/detection-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DetectionResult } from "@/types"

/**
 * First launch setup: a welcome, then three steps. Choose a mic, choose where
 * speech becomes words, and try it by saying a verse. A fresh install has no
 * mic chosen and no Deepgram key, so it starts with `setupDone` off. Settings
 * hydration turns it on for a copy of Hark that had either before setup
 * existed. Setup is done for good the first time Hark really listens, from
 * here or from anywhere else: the speech service connected and the mic sent
 * audio (see `transcription.ready`). That can happen while step 3 is still on
 * screen, so the screens stay until the operator opens Hark.
 */
export type SetupStage = "welcome" | "mic" | "speech" | "try"

/** The screens in order. The rail marks the steps before the current one done. */
export const STAGES: SetupStage[] = ["welcome", "mic", "speech", "try"]

interface SetupState {
  stage: SetupStage
  /** Step 1 is open, with the mic list and the level bar. */
  choosingMic: boolean
  /** Speech on this computer is chosen for step 2, instead of a key. */
  offline: boolean
  /** Step 2 was shown, so its default is not picked again. */
  speechShown: boolean
  /** Put away until Hark next starts. */
  hidden: boolean
  /** The operator opened Hark from step 3, so the tour can be offered. */
  finished: boolean
  /** Step 3 has started listening, so the screens stay even once setup is done. */
  running: boolean
  /** Hark is starting to listen for step 3. */
  starting: boolean
  /** Step 3 is listening: the speech service connected and the mic sent audio. */
  listening: boolean
  /** Why Hark couldn't start listening, said for the operator. */
  error: string | null
  /** When step 3 began listening, so only what Hark heard since counts. */
  since: number
  /** How many phrases were in the transcript before step 3 began. */
  from: number
  /** The first verse Hark detected in step 3. */
  found: DetectionResult | null
  /** The session step 3 started, so only that one is stopped on the way out. */
  origin: number | null
}

const START: SetupState = {
  stage: "welcome",
  choosingMic: false,
  offline: false,
  speechShown: false,
  hidden: false,
  finished: false,
  running: false,
  starting: false,
  listening: false,
  error: null,
  since: 0,
  from: 0,
  found: null,
  origin: null,
}

export const useSetup = create<SetupState>(() => START)

/**
 * Setup shows until the operator opens Hark or puts it away for now. A copy
 * of Hark that was set up before shows nothing, unless step 3 is running.
 */
export function setupShowing(): boolean {
  const s = useSetup.getState()
  return !s.hidden && !s.finished && (!useSettingsStore.getState().setupDone || s.running)
}

/** The tour is offered once, right after setup is finished. */
export function tourOffer(setupDone: boolean, tourOffered: boolean, finished: boolean): boolean {
  return setupDone && finished && !tourOffered
}

/**
 * Step 2 is done once a Deepgram key passed its check, or speech on this
 * computer is chosen, its model is downloaded and the processor can run it.
 */
export function speechReady(
  deepgramApiKey: string | null,
  offline: boolean,
  modelReady: boolean,
  oldProcessor: boolean,
): boolean {
  return offline ? modelReady && !oldProcessor : deepgramApiKey !== null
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
  if (error?.includes("isn't downloaded yet")) {
    return "Speech on this computer isn't downloaded yet. Go back to download it, or use a Deepgram key instead."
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

/** Numbers each try at step 3, so one the operator left is dropped when it replies. */
let attempt = 0

/** Stop the session step 3 started, if it is still the one running. */
function stopOurs(): void {
  const mine = useSetup.getState().origin
  if (mine === null) return
  if (useTranscriptStore.getState().isTranscribing && transcription.origin() === mine) {
    void transcription.stop()
  }
}

/** The first detection heard since step 3 began listening. */
function firstHeard(): DetectionResult | null {
  const { since } = useSetup.getState()
  const { detections, heardAt } = useDetectionStore.getState()
  // The list is newest first, so the last match is the first one heard.
  return detections.filter((d) => (heardAt[d.verse_ref] ?? 0) >= since).at(-1) ?? null
}

useDetectionStore.subscribe(() => {
  const s = useSetup.getState()
  if (s.stage !== "try" || s.found !== null || s.since === 0) return
  const found = firstHeard()
  if (found) useSetup.setState({ found })
})

export const setup = {
  /** Go to a screen. Step 1 checks the mic, and step 3 listens. */
  goto(stage: SetupStage) {
    const s = useSetup.getState()
    if (s.stage === "try" && stage !== "try") {
      attempt++
      stopOurs()
      useSetup.setState({ starting: false, listening: false, error: null, found: null })
    }
    const patch: Partial<SetupState> = { stage, choosingMic: stage === "mic" }
    if (stage === "speech" && !s.speechShown) {
      // A saved key is used. Without one, speech on this computer needs nothing.
      patch.speechShown = true
      patch.offline = useSettingsStore.getState().deepgramApiKey === null
    }
    useSetup.setState(patch)
    if (stage === "mic") void refreshDevices()
    if (stage === "try") void setup.listen()
  },

  /** Whisper needs no key, so it also completes step 2. */
  useOffline() {
    useSettingsStore.getState().setSttProvider("whisper")
    useSetup.setState({ offline: true, speechShown: true, error: null })
  },

  /** Back to step 2 with a key, as when Whisper isn't in this copy of Hark. */
  useKey() {
    useSetup.setState({ offline: false, speechShown: true, error: null })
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

  /** Leave step 3 with Hark listening, so the verse it found waits in Heard today. */
  open() {
    useSetup.setState({ finished: true, choosingMic: false })
  },

  /**
   * Step 3: speech goes to the service set up in step 2, and Hark starts
   * listening. The start command returns before the speech service connects
   * and before the mic sends audio, so setup waits for both. Setup is done
   * only then. If it can't start, or the service or the mic fails or doesn't
   * answer first, step 3 stays with the reason, said there and only there.
   */
  async listen() {
    if (useSetup.getState().starting) return
    const mine = ++attempt
    const settings = useSettingsStore.getState()
    if (!useSetup.getState().offline && settings.deepgramApiKey) settings.setSttProvider("deepgram")
    useSetup.setState({
      starting: true,
      listening: false,
      error: null,
      found: null,
      running: true,
      since: Date.now(),
      from: useTranscriptStore.getState().segments.length,
    })
    await transcription.start({ ownErrors: true })
    // The operator went back while Hark started. Going back had no session to
    // stop yet, so the one this start made is stopped now, unless they are
    // back on step 3 and its new try uses it.
    if (mine !== attempt) {
      const away = useSetup.getState().stage !== "try"
      if (away && useTranscriptStore.getState().isTranscribing) void transcription.stop()
      return
    }
    useSetup.setState({ origin: transcription.origin() })
    let error: string | null
    if (useTranscriptStore.getState().isTranscribing) {
      error = await readyInTime(
        useSettingsStore.getState().sttProvider === "whisper",
        transcription.origin(),
      )
    } else error = transcription.refusal() ?? "Try again."
    // The operator went back while Hark started. Going back stopped it.
    if (mine !== attempt) return
    if (error === null) {
      useSettingsStore.getState().setSetupDone(true)
      useSetup.setState({ starting: false, listening: true, found: firstHeard() })
    } else {
      useSetup.setState({ starting: false, error: startError(error) })
    }
  },

  /** Back to the start, for tests. */
  reset() {
    attempt++
    useSetup.setState(START)
  },
}
