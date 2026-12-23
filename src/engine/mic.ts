import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { useSetup } from "@/engine/first-launch"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { closeMicTest, useMicTest } from "@/stores/mic-test-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "./notify"
import { all, on } from "./tauri"
import { transcription, type StartResult } from "./transcription"

export { useMicTest }

/** The mic check behind the level meter could not open the mic, or lost it. */
export const useMicCheck = create<{ failed: boolean }>(() => ({ failed: false }))

/** How long the mic check waits before it tries a mic that failed again. */
const RETRY_MS = 2000

/**
 * Test mic in Settings. When Hark is already listening it only shows the
 * words. Otherwise it starts listening for the test and stops again when the
 * test ends or Settings leaves the Microphone section. Listening for the test
 * only shows words: nothing heard is acted on, and the words are dropped when
 * the test ends.
 */
export const micTest = {
  async start(): Promise<void> {
    const from = useTranscriptStore.getState().segments.length
    // A mic change is between its stop and its start. The test joins that
    // restart instead of starting its own, so the service keeps the mic.
    const restart = currentRestart()
    if (restart) {
      useMicTest.setState({ open: true, ownsListening: restart.test, from })
      return
    }
    const listening = transcription.listening()
    useMicTest.setState({ open: true, ownsListening: !listening, from })
    if (listening) return
    // A start that opens nothing closes the test itself.
    await transcription.startTest()
  },

  async stop(): Promise<void> {
    const { open, ownsListening } = useMicTest.getState()
    if (!open) return
    closeMicTest()
    // In the middle of a mic change nothing is listening, and the change
    // sees the test has ended and does not start again.
    if (ownsListening && transcription.testOnly()) await transcription.stop()
  },

  /**
   * Try a failed stop again from the test card. Once the stop goes through
   * nothing is listening, so the test has nothing left to show and ends.
   */
  async retryStop(): Promise<void> {
    await transcription.stop()
    if (useTranscriptStore.getState().stopError === null && !transcription.listening())
      closeMicTest()
  },
}

/**
 * A start was already on its way when the mic changed, so it opens the mic
 * from before. Listening starts again on the new one once it is running.
 */
let staleStart = false

/**
 * A start failed. If it opened a mic that is not the one chosen now, start
 * once more on the chosen one, for the same kind of session, and return true
 * so the failure says nothing. The new start reads the mic chosen by then,
 * so a second failure is its own and does not try again.
 */
function retryOnNewMic(test: boolean): boolean {
  const moved = staleStart || transcription.device() !== useSettingsStore.getState().audioDeviceId
  staleStart = false
  if (!moved) return false
  const failed = transcription.session()
  // After every subscriber has seen the failed start end. A stop since, as
  // when Settings closes on a test, ends it.
  queueMicrotask(() => {
    if (transcription.session() !== failed) return
    void (test ? transcription.startTest() : transcription.resume())
  })
  return true
}

/** A new mic choice, or the default mic going away, while Hark is listening. */
function micChanged(): void {
  if (useTranscriptStore.getState().isTranscribing) restartListening()
  // A start waiting on a stop has not read the mic yet.
  else if (transcription.starting() && !transcription.stopping()) staleStart = true
}

/**
 * Send Mic boost to the backend. When it doesn't get there the slider shows a
 * boost the mic hasn't got, so say so, unless a newer one is on its way.
 */
function sendGain(): void {
  const { gain } = useSettingsStore.getState()
  void invoke("set_mic_gain", { gain }).then(
    () => notify.clear("mic-boost"),
    (e: unknown) => {
      console.error("[mic] boost not set", e)
      if (gain !== useSettingsStore.getState().gain) return
      notify.error("Mic boost didn't take effect", {
        id: "mic-boost",
        detail:
          "Move Mic boost again in Settings. If this comes back, close Hark and open it again.",
      })
    },
  )
}

/**
 * Keeps the mic in step with Settings, without React effects:
 * - While Microphone, or step 1 of first launch setup, is open and Hark is not
 *   listening, a mic check feeds the level meter.
 * - A new mic choice restarts the check, or restarts listening so the service
 *   moves to the new mic.
 * - Mic boost goes to the backend as it changes, so it applies mid-service.
 */
export function startMicWatch(): () => void {
  let checking = false
  let device = useSettingsStore.getState().audioDeviceId
  // Each check gets a number, so the end of one that was replaced is ignored.
  let check = 0
  let retry: ReturnType<typeof setTimeout> | undefined

  const wantsCheck = () => {
    const d = useSettingsDialogStore.getState()
    return (
      ((d.isOpen && d.activeSection === "audio") || useSetup.getState().choosingMic) &&
      !transcription.listening()
    )
  }

  // The mic would not open or went away. Try again, so a mic plugged back in
  // shows on the meter without leaving the section.
  const failed = (id: number) => {
    if (!checking || id !== check) return
    useMicCheck.setState({ failed: true })
    clearTimeout(retry)
    retry = setTimeout(startCheck, RETRY_MS)
  }

  const startCheck = () => {
    clearTimeout(retry)
    const id = ++check
    void invoke("start_mic_check", {
      deviceId: useSettingsStore.getState().audioDeviceId,
      check: id,
    }).catch(() => failed(id))
  }

  const endCheck = () => {
    clearTimeout(retry)
    check++
    useMicCheck.setState({ failed: false })
    void invoke("stop_mic_check").catch(() => {})
  }

  const sync = () => {
    const want = wantsCheck()
    if (want === checking) return
    checking = want
    if (want) startCheck()
    else endCheck()
  }

  const leaveTest = () => {
    const d = useSettingsDialogStore.getState()
    if (!d.isOpen || d.activeSection !== "audio") void micTest.stop()
  }

  // The backend starts with its own boost, so it gets the saved one now.
  sendGain()
  sync()
  return all([
    transcription.onSupersededStart(retryOnNewMic),
    on<number>("mic_check_ended", failed),
    on<number>("mic_check_opened", (opened) => {
      if (checking && opened === check) useMicCheck.setState({ failed: false })
    }),
    useSettingsDialogStore.subscribe(() => {
      leaveTest()
      sync()
    }),
    useSetup.subscribe((s, prev) => {
      if (s.choosingMic !== prev.choosingMic) sync()
    }),
    useTranscriptStore.subscribe((s, prev) => {
      if (s.isTranscribing !== prev.isTranscribing || s.connectionStatus !== prev.connectionStatus)
        sync()
      if (s.isTranscribing && !prev.isTranscribing) {
        // The start opened the mic chosen when it began. Start again on the
        // one chosen since. Wait until every subscriber has seen this start,
        // so the sermon loop sees the kind of session that began.
        const moved =
          staleStart || transcription.device() !== useSettingsStore.getState().audioDeviceId
        const started = transcription.session()
        staleStart = false
        if (moved) {
          queueMicrotask(() => {
            if (transcription.session() === started) restartListening()
          })
        }
      } else if (
        !s.isTranscribing &&
        !transcription.starting() &&
        // A start that fails settles before it says so, and its failure needs the flag.
        s.connectionStatus !== "connecting"
      ) {
        staleStart = false
      }
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.gain !== prev.gain) sendGain()
      if (s.audioDeviceId === device) return
      device = s.audioDeviceId
      if (checking) startCheck()
      else micChanged()
    }),
    () => {
      staleStart = false
      if (checking) endCheck()
    },
  ])
}

/**
 * A mic change is stopping listening to start it again, for the test or for
 * the service. Another change in that time joins it: the start reads the mic
 * chosen by then. A second stop would lose what kind of session was
 * listening. Test mic opened in that time joins it too. `stopped` is the
 * session its stop began.
 */
let restarting: { test: boolean; stopped: number; done: Promise<StartResult> } | null = null

/**
 * The mic change under way, while it still stands for what Hark should be
 * listening for. A start or stop made since replaces it, and it will not
 * start anything.
 */
function currentRestart(): { test: boolean; done: Promise<StartResult> } | null {
  return restarting?.stopped === transcription.session() ? restarting : null
}

/**
 * A mic change has stopped the service and will start it again. Nothing is
 * listening in that time, but the service has not ended. This resolves to
 * how that start ends, "held" when it starts nothing, for example because
 * the stop failed. Null when no such change is under way. A mic change that
 * restarts Test mic does not count: closing Settings ends the test, and then
 * nothing starts.
 */
export function serviceRestart(): Promise<StartResult> | null {
  const restart = currentRestart()
  return restart && !restart.test ? restart.done : null
}

/**
 * Whether the stop that is happening right now is a mic change's own stop for
 * the service. The stop reports itself before `serviceRestart` can see the
 * change, so this is true from the first moment of it.
 */
export function restartingService(): boolean {
  return restarting !== null && !restarting.test
}

/**
 * Listen again so the new mic choice takes effect, for the service or for the
 * test, whichever was listening. Listening that ends while the old session
 * stops stays ended: a stop or a start in that time changes the session, and
 * closing Settings ends the test.
 */
function restartListening(): void {
  if (restarting) return
  const test = transcription.testOnly()
  const restart = { test, stopped: NaN, done: Promise.resolve<StartResult>("held") }
  restarting = restart
  const stopping = transcription.stopToRestart()
  restart.stopped = transcription.session()
  restart.done = listenAgain(test, stopping, restart.stopped)
}

/** The rest of a restart, once its stop is out. */
async function listenAgain(
  test: boolean,
  stopping: Promise<void>,
  stopped: number,
): Promise<StartResult> {
  try {
    await stopping
  } catch (e) {
    // Nothing is known about the session now, so nothing starts again.
    console.error("[mic] stop for a mic change failed", e)
    return "held"
  } finally {
    // Later mic changes must not wait on this one.
    restarting = null
  }
  if (transcription.session() !== stopped) {
    // A stop in that time ended listening, so a test that joined has nothing to show.
    if (!transcription.listening()) closeMicTest()
    return "held"
  }
  if (test && !useMicTest.getState().ownsListening) return "held"
  return test ? transcription.startTest() : transcription.resume()
}

/**
 * Fix mic's "Use System default". Choosing it restarts listening through the
 * watch above. When it was already chosen, the default mic itself went away,
 * so listening starts again to pick up whatever the computer uses now.
 */
export function switchToDefaultMic(): void {
  const settings = useSettingsStore.getState()
  if (settings.audioDeviceId !== null) settings.setAudioDeviceId(null)
  else micChanged()
}
