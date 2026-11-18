import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { useSetup } from "@/lib/first-launch"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { all } from "./tauri"
import { transcription } from "./transcription"

interface MicTestState {
  /** The test card is showing the words Hark hears. */
  open: boolean
  /** Hark started listening for the test, so ending the test stops it. */
  ownsListening: boolean
  /** Transcript segments that came before the test, which it does not show. */
  from: number
}

export const useMicTest = create<MicTestState>(() => ({
  open: false,
  ownsListening: false,
  from: 0,
}))

/**
 * Test mic in Settings. When Hark is already listening it only shows the
 * words. Otherwise it starts listening for the test and stops again when the
 * test ends or Settings leaves the Microphone section. Listening for the test
 * only shows words: nothing heard is acted on, and the words are dropped when
 * the test ends.
 */
export const micTest = {
  async start(): Promise<void> {
    const t = useTranscriptStore.getState()
    const listening = t.isTranscribing || t.connectionStatus === "connecting"
    useMicTest.setState({ open: true, ownsListening: !listening, from: t.segments.length })
    if (listening) return
    await transcription.startTest()
    // Starting failed and was reported. There is nothing to test.
    if (!useTranscriptStore.getState().isTranscribing) useMicTest.setState(closed)
  },

  async stop(): Promise<void> {
    const { open, ownsListening, from } = useMicTest.getState()
    if (!open) return
    useMicTest.setState(closed)
    if (!ownsListening) return
    useTranscriptStore.setState((s) => ({
      segments: s.segments.slice(0, from),
      currentPartial: "",
    }))
    // Listening for the service may have taken over from the test since.
    if (transcription.testOnly()) await transcription.stop()
  },
}

const closed: MicTestState = { open: false, ownsListening: false, from: 0 }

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

  const wantsCheck = () => {
    const d = useSettingsDialogStore.getState()
    const t = useTranscriptStore.getState()
    return (
      ((d.isOpen && d.activeSection === "audio") || useSetup.getState().choosingMic) &&
      !t.isTranscribing &&
      t.connectionStatus !== "connecting"
    )
  }

  const startCheck = () =>
    invoke("start_mic_check", { deviceId: useSettingsStore.getState().audioDeviceId }).catch(
      // A missing mic shows as a flat meter with "Not hearing anything".
      () => {},
    )

  const sync = () => {
    const want = wantsCheck()
    if (want === checking) return
    checking = want
    if (want) void startCheck()
    else void invoke("stop_mic_check").catch(() => {})
  }

  const leaveTest = () => {
    const d = useSettingsDialogStore.getState()
    if (!d.isOpen || d.activeSection !== "audio") void micTest.stop()
  }

  // The backend starts with its own boost, so it gets the saved one now.
  void invoke("set_mic_gain", { gain: useSettingsStore.getState().gain }).catch(() => {})
  sync()
  return all([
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
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.gain !== prev.gain) void invoke("set_mic_gain", { gain: s.gain }).catch(() => {})
      if (s.audioDeviceId === device) return
      device = s.audioDeviceId
      if (checking) void startCheck()
      else if (useTranscriptStore.getState().isTranscribing) void restartListening()
    }),
    () => {
      if (checking) void invoke("stop_mic_check").catch(() => {})
    },
  ])
}

/**
 * Listen again so the new mic choice takes effect, for the service or for the
 * test, whichever was listening. Listening that ends while the old session
 * stops stays ended: a stop, a start or a newer restart in that time changes
 * the session, and closing Settings ends the test.
 */
async function restartListening(): Promise<void> {
  const test = transcription.testOnly()
  const stopping = transcription.stop()
  const stopped = transcription.session()
  await stopping
  if (transcription.session() !== stopped) return
  if (test && !useMicTest.getState().ownsListening) return
  await (test ? transcription.startTest() : transcription.start())
}

/**
 * Fix mic's "Use System default". Choosing it restarts listening through the
 * watch above. When it was already chosen, the default mic itself went away,
 * so listening starts again to pick up whatever the computer uses now.
 */
export function switchToDefaultMic(): void {
  const settings = useSettingsStore.getState()
  if (settings.audioDeviceId !== null) settings.setAudioDeviceId(null)
  else if (useTranscriptStore.getState().isTranscribing) void restartListening()
}
