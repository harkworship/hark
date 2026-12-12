import { create } from "zustand"
import { notify } from "@/engine/notify"
import { MIC_FAILED, transcription } from "@/engine/transcription"
import { chooseTranslation, sayBibleFailed } from "@/engine/translation"
import { refreshDevices, sayMicListFailed } from "@/lib/settings-dialog"
import { bibleActions } from "@/hooks/use-bible"
import { useSpeechModel } from "@/lib/speech-model"
import { useAudioStore } from "@/stores/audio-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DetectionResult } from "@/types"

/**
 * First launch setup: a welcome, then five steps. Choose a mic, choose how
 * Hark hears, see the Bibles and hymnals it has, practise the keys, and try
 * it by saying a verse. A fresh install has no
 * mic chosen and no Deepgram key, so it starts with `setupDone` off. Settings
 * hydration turns it on for a copy of Hark that had either before setup
 * existed. Setup is done for good the first time Hark really listens, from
 * here or from anywhere else: the speech service connected and the mic sent
 * audio (see `transcription.ready`). That can happen while the last step is still
 * on screen, so the screens stay until the operator opens Hark.
 */
export type SetupStage = "welcome" | "mic" | "speech" | "library" | "keys" | "try"

/** The screens in order. The step bar marks the steps before the current one done. */
export const STAGES: SetupStage[] = ["welcome", "mic", "speech", "library", "keys", "try"]

interface SetupState {
  stage: SetupStage
  /** Step 1 is open, with the mic list and the level bar. */
  choosingMic: boolean
  /** Speech on this computer is chosen for Hearing, instead of a key. */
  offline: boolean
  /** The Hearing step was shown, so its default is not picked again. */
  speechShown: boolean
  /** Put away until Hark next starts. */
  hidden: boolean
  /** The operator opened Hark from Try it, so the tour can be offered. */
  finished: boolean
  /** Try it has started listening, so the screens stay even once setup is done. */
  running: boolean
  /** Hark is starting to listen for Try it. */
  starting: boolean
  /** Try it is listening: the speech service connected and the mic sent audio. */
  listening: boolean
  /** The last step waits for the speech model to finish downloading before it listens. */
  waitingForModel: boolean
  /** Why Hark couldn't start listening, said for the operator. */
  error: string | null
  /** When Try it began listening, so only what Hark heard since counts. */
  since: number
  /** How many phrases were in the transcript before Try it began. */
  from: number
  /** The first verse Hark detected in Try it. */
  found: DetectionResult | null
  /** The found verse is on the practice screen. A later one doesn't replace it. */
  shown: boolean
  /** The session Try it started, so only that one is stopped on the way out. */
  origin: number | null
  /** The Bible the library step is switching to. Continue waits for it. */
  switchingBible: number | null
  /** The Bible the library step couldn't switch to, and why. */
  bibleFailed: { id: number; why: string } | null
  /** Why the mic step couldn't list the mics. */
  micListFailed: string | null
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
  waitingForModel: false,
  error: null,
  since: 0,
  from: 0,
  found: null,
  shown: false,
  origin: null,
  switchingBible: null,
  bibleFailed: null,
  micListFailed: null,
}

export const useSetup = create<SetupState>(() => START)

/**
 * Setup shows until the operator opens Hark or puts it away for now. A copy
 * of Hark that was set up before shows nothing, unless Try it is running.
 */
export function setupShowing(): boolean {
  const s = useSetup.getState()
  return !s.hidden && !s.finished && (!useSettingsStore.getState().setupDone || s.running)
}

/**
 * Words heard now are practice, so hands-off mode never shows them: setup is
 * showing, the session listening is one a Try it start still out is making,
 * or it is one Try it made. Leaving setup swaps that session for a fresh one
 * (see `handOver`). A session the operator started since is never practice.
 */
export function practicing(): boolean {
  return (
    setupShowing() ||
    transcription.isPractice() ||
    (inflight !== null && transcription.origin() === transcription.ownStart()) ||
    (practiceOrigin !== null && transcription.origin() === practiceOrigin)
  )
}

/** The tour is offered once, right after setup is finished. */
export function tourOffer(setupDone: boolean, tourOffered: boolean, finished: boolean): boolean {
  return setupDone && finished && !tourOffered
}

/**
 * Whether the Hearing step can move on. Speech on this computer can while its
 * model downloads, since the download carries on and the last step waits for
 * it. A download that stopped part way can't, nor can an old processor.
 */
export function speechCanContinue(
  deepgramApiKey: string | null,
  offline: boolean,
  modelReady: boolean,
  downloading: boolean,
  oldProcessor: boolean,
): boolean {
  if (!offline) return deepgramApiKey !== null
  return !oldProcessor && (modelReady || downloading)
}

/**
 * How long Start listening waits for Hark to be listening. Deepgram tries
 * three sockets (up to 4 s each), then gives REST 15 s to answer plus an
 * in-flight 8 s call before failing the start.
 */
export const CONNECT_WAIT_MS = 45_000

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

/** Why a session that is no longer ready stopped or failed. */
function unreadyReason(origin: number): string {
  return (
    transcription.lastError(origin) ??
    (useAudioStore.getState().sourceLost
      ? MIC_FAILED
      : "The speech provider closed the connection.")
  )
}

/**
 * Null once Hark is listening, or why it isn't. A session that fails or
 * doesn't get ready in time is stopped, so the mic isn't left on behind the
 * card.
 */
async function readyInTime(whisper: boolean, origin: number, mine: number): Promise<string | null> {
  const deadline = Date.now() + (whisper ? WHISPER_WAIT_MS : CONNECT_WAIT_MS)
  let answer: string | null = null
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const left = Math.max(0, deadline - Date.now())
    const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), left)))
    answer = await Promise.race([transcription.ready(), late])
    clearTimeout(timer)
    if (answer === null) {
      // Recheck before accepting: stt_ended, stt_error or mic loss can land in
      // the same tick right after ready() resolved.
      if (transcription.origin() === origin && transcription.isReady()) return null
      answer = unreadyReason(origin)
      break
    }
    if (transcription.origin() === origin) {
      // A transient speech or mic error can settle `ready()` just before the
      // same session recovers (for example Deepgram falling back to REST via
      // stt_late, or a mic blip recovering).
      if (transcription.isReady()) return null
      const t = useTranscriptStore.getState()
      const recovered =
        answer !== "late" &&
        t.isTranscribing &&
        (answer === MIC_FAILED
          ? !useAudioStore.getState().sourceLost
          : t.connectionStatus === "connected")
      if (recovered && Date.now() < deadline) continue
    }
    break
  }
  const why =
    answer !== "late"
      ? answer
      : transcription.waitingForMic()
        ? NO_AUDIO
        : whisper
          ? NO_MODEL
          : NO_ANSWER
  // Stopping below clears any standing mic problem, so only a persistent error
  // notice the engine already posted for this start counts as said.
  const said = answer !== "late" && transcription.errorReported(origin)
  // Only the session Setup started. One the operator started since, from the
  // island say, is theirs.
  if (useTranscriptStore.getState().isTranscribing && transcription.origin() === origin) {
    await transcription.stop()
  }
  // The card is hidden, so nobody reads the reason there. An attempt the
  // operator already left with Back says nothing.
  if (!said && mine === attempt && useSetup.getState().hidden) {
    notify.error("Hark did not start listening", { detail: why })
  }
  return why
}

/** Numbers each try at Try it, so one the operator left is dropped when it replies. */
let attempt = 0

/** Stops watching the speech model download for the last step. */
let stopWaiting: (() => void) | null = null

function unwait(): void {
  stopWaiting?.()
  stopWaiting = null
}

const MODEL_STOPPED =
  "The speech model stopped downloading. Go back to Hearing to start it again, or use a Deepgram key."

/**
 * The model is still downloading. The last step says so and listens once it
 * lands. A download that stops or fails first leaves the reason instead.
 */
function waitForModel(): void {
  unwait()
  useSetup.setState({ waitingForModel: true, starting: false, listening: false, error: null })
  stopWaiting = useSpeechModel.subscribe((m) => {
    if (m.status?.ready) {
      unwait()
      useSetup.setState({ waitingForModel: false })
      void setup.listen()
    } else if (m.received === null) {
      unwait()
      useSetup.setState({ waitingForModel: false, error: MODEL_STOPPED })
    }
  })
}

/** Stop the session Try it started (or is still starting), if it is still the current one. */
async function stopOurs(): Promise<void> {
  const mine = useSetup.getState().origin
  const isOurs =
    transcription.listening() &&
    (transcription.isPractice() || (mine !== null && transcription.origin() === mine))
  if (isOurs) {
    transcription.endPractice()
    const stopping = transcription.stop()
    // halt() already advanced `session` synchronously, so clear practice state
    // now rather than after `await`, when a newer Try it attempt may have begun.
    transcription.dropErrors()
    transcription.clearPracticeWords()
    await stopping
    return
  }
  transcription.dropErrors()
  transcription.clearPracticeWords()
}

/** A guess from the verse's meaning, which a reference or quote heard later beats. */
const guess = (d: DetectionResult | null) => d?.source === "vector"

/**
 * The first detection heard since Try it began listening. A reference or a
 * quote comes before any guess from meaning, even one heard first.
 */
function firstHeard(): DetectionResult | null {
  const { since } = useSetup.getState()
  const { detections, heardAt } = useDetectionStore.getState()
  const all = detections.filter((d) => (heardAt[d.verse_ref] ?? 0) >= since)
  const sure = all.filter((d) => !guess(d))
  const heard = sure.length > 0 ? sure : all
  if (heard.length === 0) return null
  // The earliest batch with words, strongest first. A hit without them, which
  // Show could only give as a reference, counts only while there's no other.
  const batches = [...new Set(heard.map((d) => heardAt[d.verse_ref]))].sort((a, b) => a - b)
  for (const at of batches) {
    const hit = heard.find((d) => heardAt[d.verse_ref] === at && d.verse_text)
    if (hit) return hit
  }
  return heard.find((d) => heardAt[d.verse_ref] === batches[0]) ?? null
}

const LOST = "Hark stopped listening. Try again, or go back and check the microphone."
const RECONNECTING = "Hark lost the speech service and is connecting again."
const MIC_LOST = "Hark can't hear the microphone. Check its cable, or go back and pick another."

/**
 * Keep Try it honest about the session it started. A stopped session takes
 * Open Hark away for good. A speech error or a lost mic takes it away until
 * the service or the mic is back, since the island that says so is covered.
 */
function recheck(): void {
  const s = useSetup.getState()
  if (s.stage !== "try" || s.finished || s.hidden) return
  const t = useTranscriptStore.getState()
  const micLost = useAudioStore.getState().sourceLost
  const passing = s.error === RECONNECTING || s.error === MIC_LOST
  if (!s.listening && !passing) return
  const why = !t.isTranscribing
    ? LOST
    : t.connectionStatus !== "connected"
      ? RECONNECTING
      : micLost
        ? MIC_LOST
        : null
  if (why === null) {
    if (!s.listening) useSetup.setState({ listening: true, error: null })
  } else if (s.listening || why !== s.error) {
    useSetup.setState({ listening: false, error: why })
  }
}

useTranscriptStore.subscribe(recheck)
useAudioStore.subscribe((a, prev) => {
  if (a.sourceLost !== prev.sourceLost) recheck()
})

/**
 * The start Try it has out, which ends once that start has replied and, if the
 * operator left meanwhile, stopped what it made. A new try waits for it, so two
 * starts never race and a stale one never stops the new session.
 */
let inflight: Promise<void> | null = null

/** The session Try it made last. It stays practice for as long as it listens. */
let practiceOrigin: number | null = null

useDetectionStore.subscribe(() => {
  const s = useSetup.getState()
  if (!setupShowing() || s.stage !== "try" || s.shown || s.since === 0) return
  if (s.found?.verse_text && !guess(s.found)) return
  const found = firstHeard()
  if (found && found !== s.found) setFound(found)
})

/**
 * Try it's verse. One heard without words, when the Bible was busy say, gets
 * them from the Bible, as the heard card does, so Show has more than a reference.
 */
function setFound(found: DetectionResult | null): void {
  useSetup.setState({ found })
  if (found === null || found.verse_text) return
  bibleActions.fetchVerse(found.book_number, found.chapter, found.verse).then(
    (v) => {
      if (v?.text && useSetup.getState().found === found) {
        useSetup.setState({
          found: { ...found, verse_text: v.text, translation_id: v.translation_id },
        })
      }
    },
    // The reference stays, which is still the verse heard.
    () => {},
  )
}

/**
 * A verse found with words stays, and so does one already shown. One without
 * words, or a guess from meaning, gives way to a better one.
 */
const kept = (found: DetectionResult | null) =>
  (found?.verse_text && !guess(found)) || useSetup.getState().shown
    ? found
    : (firstHeard() ?? found)

/** Whether the session listening now is the one this start made. */
const ours = (made: number) =>
  useTranscriptStore.getState().isTranscribing && transcription.origin() === made

/** One start for Try it, see `setup.listen`. */
async function startTry(mine: number): Promise<void> {
  // A session from an earlier try that has since failed is put away first.
  await stopOurs()
  if (mine !== attempt) return
  // Skipped while this one waited its turn: nothing was sent, so nothing is.
  if (useSetup.getState().hidden) {
    useSetup.setState({ starting: false })
    return
  }
  const settings = useSettingsStore.getState()
  if (!useSetup.getState().offline && settings.deepgramApiKey) settings.setSttProvider("deepgram")
  useSetup.setState({
    running: true,
    since: Date.now(),
    from: useTranscriptStore.getState().segments.length,
  })
  const was = transcription.ownStart()
  await transcription.start({ ownErrors: true, practice: true })
  // Read from the start itself, since the operator can have stopped it and
  // started the service by the time it replies. Null: it was held.
  const made = transcription.ownStart() !== was ? transcription.ownStart() : null
  // The operator left Try it while Hark started. Leaving had no session to
  // stop yet, so the one this start made is stopped now. A new try waits for
  // this, then starts its own.
  if (mine !== attempt) {
    if (made !== null && ours(made)) {
      transcription.endPractice()
      await transcription.stop()
    }
    transcription.clearPracticeWords()
    return
  }
  useSetup.setState({ origin: made })
  practiceOrigin = made
  let error: string | null
  if (made !== null && ours(made)) {
    error = await readyInTime(useSettingsStore.getState().sttProvider === "whisper", made, mine)
  } else {
    error =
      (made !== null && transcription.takeFailure(made)) || transcription.refusal() || "Try again."
  }
  // The operator went back while Hark started. Going back stopped it.
  if (mine !== attempt) {
    transcription.clearPracticeWords()
    return
  }
  // Recheck at the commit point: stt_ended, stt_error or mic loss can land in
  // the microtask between readyInTime returning and startTry resuming.
  if (
    error === null &&
    (made === null || transcription.origin() !== made || !transcription.isReady())
  ) {
    error = made === null ? "Try again." : unreadyReason(made)
    const said = made !== null && transcription.errorReported(made)
    if (made !== null && ours(made)) {
      await transcription.stop()
      if (mine !== attempt) {
        transcription.clearPracticeWords()
        return
      }
    }
    if (!said && useSetup.getState().hidden) {
      notify.error("Hark did not start listening", { detail: error })
    }
  }
  if (error === null) {
    useSettingsStore.getState().setSetupDone(true)
    // Keep a verse already found while Hark got ready. Hearing it again
    // since would make another one look first.
    useSetup.setState({ starting: false, listening: true })
    setFound(kept(useSetup.getState().found))
  } else {
    useSetup.setState({ starting: false, error: startError(error) })
  }
  // Skipped while this start was out: Skip left the swap to it.
  if (useSetup.getState().hidden) swapPractice()
}

/** Stop Try it's session and listen again in a new one, for the service. */
async function freshSession(): Promise<void> {
  await transcription.stopToRestart()
  if (!transcription.unconfirmed()) await transcription.start()
}

/**
 * Setup is going away from Try it. Words from Try it can still be on their
 * way through detection, so its session is swapped for a fresh one and they
 * stay behind, since a session's results never outlive it. A start still out
 * does this itself once it settles.
 */
function handOver(fromTry: boolean): void {
  if (fromTry && inflight === null) swapPractice()
}

/**
 * With nothing listening, Try it's session has stopped, and its words with it.
 * A restart for a new mic keeps the origin but not the session, so what it
 * hears is the service's.
 */
function swapPractice(): void {
  transcription.clearPracticeWords()
  if (transcription.listening() && transcription.origin() === practiceOrigin) void freshSession()
  else {
    practiceOrigin = null
    transcription.endPractice()
  }
}

/** The latest Bible picked in setup. Only it says how it went. */
let biblePick = 0

export const setup = {
  /**
   * Switch the Bible from the library step. Kept here, not in the step, so
   * going Back and returning still waits for it. Once setup is gone, the
   * island says a failure instead.
   */
  async chooseBible(id: number) {
    const pick = ++biblePick
    useSetup.setState({ switchingBible: id, bibleFailed: null })
    const why = await chooseTranslation(id, true)
    if (pick !== biblePick) return
    useSetup.setState({ switchingBible: null, bibleFailed: why ? { id, why } : null })
    const s = useSetup.getState()
    if (why && (s.hidden || s.finished)) sayBibleFailed(why)
  },

  /** Go to a screen. The mic step checks the mic, and Try it listens. */
  goto(stage: SetupStage) {
    const s = useSetup.getState()
    if (s.stage === "try" && stage !== "try") {
      attempt++
      unwait()
      transcription.clearPracticeWords()
      void stopOurs()
      useSetup.setState({
        starting: false,
        listening: false,
        waitingForModel: false,
        error: null,
        found: null,
        shown: false,
      })
    }
    const patch: Partial<SetupState> = { stage, choosingMic: stage === "mic" }
    if (stage === "speech" && !s.speechShown) {
      // A saved key is used. Without one, speech on this computer needs nothing.
      patch.speechShown = true
      patch.offline = useSettingsStore.getState().deepgramApiKey === null
    }
    useSetup.setState(patch)
    if (stage === "mic") void setup.lookAgain()
    if (stage === "try") void setup.listen()
  },

  /** Whisper needs no key, so it also completes Hearing. */
  useOffline() {
    useSettingsStore.getState().setSttProvider("whisper")
    useSetup.setState({ offline: true, speechShown: true, error: null })
  },

  /** Back to Hearing with a key, as when Whisper isn't in this copy of Hark. */
  useKey() {
    useSetup.setState({ offline: false, speechShown: true, error: null })
  },

  /**
   * Read the mics again for the mic step. The island is covered while setup
   * shows, so the step says a failure itself, and the island once it's gone.
   */
  async lookAgain() {
    const why = await refreshDevices(true)
    if (why === undefined) return
    // Only the mic step shows it. Moved on, the island says it once setup is gone.
    if (setupShowing() && useSetup.getState().stage === "mic") {
      useSetup.setState({ micListFailed: why })
    } else if (why !== null) sayMicListFailed(why)
  },

  /** Close the mic list without choosing. The tour does this when it starts. */
  leaveMic() {
    useSetup.setState({ choosingMic: false })
  },

  hide() {
    // A start waiting for the model download, or queued behind an old stop and
    // not yet sent to the backend, is called off so Hark doesn't reopen the mic
    // behind the operator's back. A start already out carries on, and the engine
    // says how it went.
    const queued =
      transcription.starting() && transcription.stopping() && transcription.isPractice()
    if (useSetup.getState().waitingForModel || queued) {
      attempt++
      unwait()
      if (queued) void stopOurs()
    }
    useSetup.setState({ hidden: true, choosingMic: false, waitingForModel: false })
    transcription.clearPracticeWords()
    handOver(useSetup.getState().stage === "try")
    // A start still out can no longer say its failure on the card.
    transcription.releaseErrors()
  },

  /** Leave Try it with Hark listening, so the verse it found waits in Heard today. */
  open() {
    useSetup.setState({ finished: true, choosingMic: false })
    handOver(true)
  },

  /**
   * Try it: speech goes to the service chosen in Hearing, and Hark starts
   * listening. The start command returns before the speech service connects
   * and before the mic sends audio, so setup waits for both. Setup is done
   * only then. If it can't start, or the service or the mic fails or doesn't
   * answer first, Try it stays with the reason, said there and only there.
   */
  async listen() {
    if (useSetup.getState().starting) return
    const model = useSpeechModel.getState()
    if (useSetup.getState().offline && !model.status?.ready && model.received !== null) {
      attempt++
      waitForModel()
      return
    }
    const mine = ++attempt
    useSetup.setState({ starting: true, listening: false, error: null, found: null, shown: false })
    while (inflight) await inflight
    if (mine !== attempt) return
    const run = startTry(mine)
    inflight = run
    try {
      await run
    } finally {
      if (inflight === run) inflight = null
    }
  },

  /** Back to the start, for tests. */
  reset() {
    attempt++
    biblePick++
    unwait()
    useSetup.setState(START)
  },
}
