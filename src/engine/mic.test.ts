import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { RESUME_WITHIN_MS, isRunning } from "@/lib/sermon-timer"
import { useDetectionStore } from "@/stores/detection-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DetectionResult } from "@/types"
import { startDetectionEvents } from "./detection"
import { island } from "./island"
import { micTest, startMicWatch, switchToDefaultMic, useMicCheck, useMicTest } from "./mic"
import { notify } from "./notify"
import { sermon, startSermonLoop } from "./sermon"
import { sermonTimer } from "./sermon-timer"
import { startTranscriptionEvents, TEST_WORDS_MS, transcription } from "./transcription"

const calls: Array<[string, Record<string, unknown> | undefined]> = []
const handlers = new Map<string, (e: { payload: unknown }) => void>()
/** Commands that wait until the test lets them finish, or fail with the error given. */
const held = new Map<string, (error?: string) => void>()
/** Commands that fail with this error. */
const failing = new Map<string, string>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args])
    if (failing.has(cmd)) return Promise.reject(failing.get(cmd))
    if (held.has(cmd)) {
      return new Promise<void>((resolve, reject) =>
        held.set(cmd, (error) => (error === undefined ? resolve() : reject(error))),
      )
    }
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

vi.mock("./notify", () => ({
  notify: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warn: vi.fn(), clear: vi.fn() },
}))

const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const sent = (cmd: string) => calls.filter(([c]) => c === cmd)
const words = () => useTranscriptStore.getState().segments.map((s) => s.text)
const mics = () => sent("start_transcription").map(([, args]) => args?.deviceId)

/** Hold the next start_transcription. Calling the result lets it finish, or fail with an error. */
function holdStart(): (error?: string) => void {
  held.set("start_transcription", () => {})
  return (error) => {
    const release = held.get("start_transcription")!
    held.delete("start_transcription")
    release(error)
  }
}

/** The backend sends words heard in a session, by default the current one. */
function hear(text: string, session = transcription.session()) {
  handlers.get("transcript_final")!({
    payload: { session, data: { text, is_final: true, confidence: 1 } },
  })
}

function emit(event: string, data: unknown) {
  handlers.get(event)!({ payload: { session: transcription.session(), data } })
}

const john316: DetectionResult = {
  verse_ref: "John 3:16",
  verse_text: "For God so loved the world",
  book_name: "John",
  book_number: 43,
  translation_id: 1,
  chapter: 3,
  verse: 16,
  confidence: 0.97,
  source: "direct",
  auto_queued: true,
  transcript_snippet: "",
  is_chapter_only: false,
}

const segment = (text: string) => ({
  id: text,
  text,
  is_final: true,
  confidence: 1,
  words: [],
  timestamp: 0,
})

let cleanups: Array<() => void> = []

beforeEach(async () => {
  calls.length = 0
  held.clear()
  failing.clear()
  // Leave whatever the last test was listening for.
  await transcription.stop()
  calls.length = 0
  island.reset()
  useMicTest.setState({ open: false, ownsListening: false, from: 0 })
  useTranscriptStore.setState({
    segments: [],
    currentPartial: "",
    isTranscribing: false,
    connectionStatus: "disconnected",
  })
  useDetectionStore.setState({ detections: [] })
  useScheduleStore.setState({ items: [] })
  useSermonSummaryStore.setState({ enabled: false })
  useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
  useMicCheck.setState({ failed: false })
  useSettingsStore.setState({
    autoTake: true,
    addHeardToSchedule: true,
    saveTranscripts: true,
    audioDeviceId: "mic-1",
    gain: 1,
  })
})

afterEach(() => {
  for (const off of cleanups) off()
  cleanups = []
})

describe("Test mic", () => {
  it("only shows words: nothing heard goes live, joins the schedule or starts the clock", async () => {
    cleanups.push(startDetectionEvents())
    await micTest.start()

    expect(sent("start_transcription")[0]?.[1]).toMatchObject({ logTranscripts: false })
    expect(transcription.testOnly()).toBe(true)
    expect(island.get().serviceStart).toBe(0)

    emit("verse_detections", [john316])
    emit("reading_mode_verse", {
      book_number: 43,
      book_name: "John",
      chapter: 3,
      verse: 17,
      verse_text: "",
    })
    await tick()

    expect(useDetectionStore.getState().detections).toEqual([])
    expect(sent("get_verse")).toEqual([])
    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("leaves the sermon summary alone", async () => {
    useSermonSummaryStore.setState({ enabled: true, summaryText: "earlier summary" })
    cleanups.push(startSermonLoop())
    await micTest.start()
    expect(useSermonSummaryStore.getState().summaryText).toBe("earlier summary")
  })

  it("stops listening and drops its words when it ends", async () => {
    useTranscriptStore.setState({ segments: [segment("before")] })
    await micTest.start()
    useTranscriptStore.getState().addSegment(segment("testing one two"))

    await micTest.stop()

    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().segments.map((s) => s.text)).toEqual(["before"])
  })

  it("only shows words when Hark was already listening, and keeps it listening", async () => {
    await transcription.start()
    calls.length = 0
    cleanups.push(startDetectionEvents())

    await micTest.start()
    expect(sent("start_transcription")).toEqual([])
    emit("verse_detections", [john316])
    expect(useDetectionStore.getState().detections).toHaveLength(1)

    await micTest.stop()
    expect(sent("stop_transcription")).toEqual([])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("gives way to listening for the service, which the test then leaves running", async () => {
    cleanups.push(startTranscriptionEvents())
    useTranscriptStore.setState({ segments: [segment("before")] })
    await micTest.start()
    useTranscriptStore.getState().addSegment(segment("testing one two"))
    await transcription.start()

    // The test's words go when the service takes over, and the test closes.
    expect(words()).toEqual(["before"])
    expect(useMicTest.getState().open).toBe(false)
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(sent("start_transcription").at(-1)?.[1]).toMatchObject({ logTranscripts: true })
    expect(transcription.testOnly()).toBe(false)
    // The service clock starts when the provider is ready, not on the reply.
    expect(island.get().serviceStart).toBe(0)
    handlers.get("stt_connected")!({ payload: { session: transcription.session(), data: null } })
    expect(island.get().serviceStart).toBeGreaterThan(0)

    useTranscriptStore.getState().addSegment(segment("in the beginning"))
    await micTest.stop()
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    // Closing the test later leaves the service's words alone.
    expect(words()).toEqual(["before", "in the beginning"])
  })

  it("drops words that arrive while it stops, and after", async () => {
    cleanups.push(startTranscriptionEvents())
    useTranscriptStore.setState({ segments: [segment("before")] })
    await micTest.start()
    const test = transcription.session()
    hear("testing one two")
    expect(words()).toEqual(["before", "testing one two"])

    held.set("stop_transcription", () => {})
    const stopping = micTest.stop()
    hear("late from the test", test)
    held.get("stop_transcription")!()
    await stopping
    hear("later still", test)
    expect(words()).toEqual(["before"])

    // The service that starts next keeps what it hears.
    await transcription.start()
    hear("in the beginning")
    expect(words()).toEqual(["before", "in the beginning"])
  })

  it("drops words from the test that arrive while the service takes over", async () => {
    cleanups.push(startTranscriptionEvents())
    await micTest.start()
    const test = transcription.session()
    const release = holdStart()
    const starting = transcription.start()
    await tick()
    hear("late from the test", test)
    release()
    await starting
    hear("in the beginning")
    expect(words()).toEqual(["in the beginning"])
  })

  it("keeps a test's words out of the service when they arrive after the service started", async () => {
    cleanups.push(startTranscriptionEvents())
    await micTest.start()
    const test = transcription.session()
    await micTest.stop()
    await transcription.start()

    // The backend was slow to deliver the test's last words.
    hear("late from the test", test)
    hear("in the beginning")
    expect(words()).toEqual(["in the beginning"])
  })

  it("forgets a test once its stop is confirmed and the late-word wait is over", async () => {
    cleanups.push(startTranscriptionEvents())
    await micTest.start()
    const test = transcription.session()
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      await micTest.stop()
      await transcription.start()
      vi.advanceTimersByTime(TEST_WORDS_MS - 1)
      hear("still the test's", test)
      expect(words()).toEqual([])
      vi.advanceTimersByTime(1)
      // The mark is gone, so the set does not grow with every test.
      hear("after the wait", test)
      expect(words()).toEqual(["after the wait"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("tells the backend which start it stops, so one still on its way does not open the mic", async () => {
    const release = holdStart()
    const starting = micTest.start()
    const test = transcription.session()
    await micTest.stop()
    release()
    await starting

    expect(sent("stop_transcription").at(-1)?.[1]).toEqual({ session: test })
    expect(sent("start_transcription").at(-1)?.[1]).toMatchObject({ session: test })
  })

  it("keeps a test opened again after the first one closed before either reached the backend", async () => {
    const releaseStart = holdStart()
    const first = micTest.start()
    held.set("stop_transcription", () => {})
    const closing = micTest.stop()
    releaseStart()
    await first

    // The stop has not been answered when the test opens again.
    const second = micTest.start()
    await tick()
    held.get("stop_transcription")!()
    await closing
    await second

    // The new test went to the backend after the stop, and the stop's reply left it alone.
    const names = calls.map(([c]) => c)
    expect(names.lastIndexOf("start_transcription")).toBeGreaterThan(
      names.indexOf("stop_transcription"),
    )
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(transcription.testOnly()).toBe(true)
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: true })
  })

  it("keeps a service word that arrives late out of the test, and in the transcript", async () => {
    cleanups.push(startTranscriptionEvents())
    await transcription.start()
    const service = transcription.session()
    hear("in the beginning")
    await transcription.stop()

    await micTest.start()
    // The backend was slow to deliver the service's last words.
    hear("was the word", service)
    handlers.get("transcript_partial")!({
      payload: {
        session: service,
        data: { text: "and the word", is_final: false, confidence: 1 },
      },
    })
    hear("testing one two")
    const { from } = useMicTest.getState()
    expect(words().slice(from)).toEqual(["testing one two"])
    expect(useTranscriptStore.getState().currentPartial).toBe("")

    await micTest.stop()
    expect(words()).toEqual(["in the beginning", "was the word"])
  })

  it("closes when the service start it opened during fails", async () => {
    const release = holdStart()
    const starting = transcription.start()
    await micTest.start()
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: false })

    release("no mic")
    await starting
    expect(useMicTest.getState().open).toBe(false)
  })

  it("closes when listening for it can't start", async () => {
    failing.set("start_transcription", "no mic")
    await micTest.start()
    expect(useMicTest.getState().open).toBe(false)
  })

  it("closes when its listening ends on its own", async () => {
    cleanups.push(startTranscriptionEvents())
    await micTest.start()
    expect(useMicTest.getState().open).toBe(true)

    handlers.get("stt_ended")!({
      payload: { session: transcription.session(), data: "socket closed" },
    })
    expect(useMicTest.getState().open).toBe(false)
  })
})

describe("mic watch", () => {
  it("sends the saved mic boost before it opens the mic", () => {
    useSettingsStore.setState({ gain: 1.7 })
    cleanups.push(startMicWatch())

    const names = calls.map(([c]) => c)
    expect(calls[0]).toEqual(["set_mic_gain", { gain: 1.7 }])
    expect(names.indexOf("set_mic_gain")).toBeLessThan(names.indexOf("start_mic_check"))
  })

  it("keeps listening off when Settings closes while a mic change restarts the test", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    expect(sent("start_transcription")).toHaveLength(1)

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    useSettingsDialogStore.setState({ isOpen: false })
    held.get("stop_transcription")!()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })

  it("ends the test when the mic changes and Hark can't stop the old one", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    expect(useMicTest.getState().open).toBe(true)

    failing.set("stop_transcription", "IPC bridge closed")
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()
    expect(transcription.unconfirmed()).toBe(true)
    failing.clear()
    await transcription.stop()

    // Settings offers Test mic again, not Stop test over nothing.
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(useMicTest.getState().open).toBe(false)
  })

  it("restarts a test once, still as a test, when the mic changes twice while it stops", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    useSettingsStore.setState({ audioDeviceId: "mic-3" })
    held.get("stop_transcription")!()
    await tick()

    expect(sent("stop_transcription")).toHaveLength(1)
    expect(mics()).toEqual(["mic-1", "mic-3"])
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({ logTranscripts: false, test: true })
    expect(transcription.testOnly()).toBe(true)
  })

  it("stays off when the test ends while two mic changes wait on its stop", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    useSettingsStore.setState({ audioDeviceId: "mic-3" })
    await micTest.stop()
    held.get("stop_transcription")!()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })

  it("starts the test fresh when it is closed and opened again while a mic change stops it", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await micTest.stop()
    const reopened = micTest.start()
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: true })
    // It waits for the stop, so it reads the mic chosen by then.
    expect(sent("start_transcription")).toHaveLength(1)
    held.get("stop_transcription")!()
    await reopened
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({ test: true })
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(transcription.testOnly()).toBe(true)
  })

  it("stays off when a test opened again during a mic change closes before the stop returns", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const firstStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    await micTest.stop()
    const reopened = micTest.start()
    await micTest.stop()
    firstStop()
    await reopened
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })

  it("keeps the service when Test mic is closed and opened again while a mic change stops it", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
    await micTest.start()
    expect(useMicTest.getState().ownsListening).toBe(false)

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await micTest.stop()
    const reopened = micTest.start()
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: false })
    held.get("stop_transcription")!()
    await reopened
    await tick()

    // The service came back on the new mic, and the test shows its words.
    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({ test: false })
    expect(transcription.testOnly()).toBe(false)
    expect(useMicTest.getState().open).toBe(true)

    // Closing Settings ends the test but leaves the service listening.
    useSettingsDialogStore.setState({ isOpen: false })
    await tick()
    expect(useMicTest.getState().open).toBe(false)
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("restarts the test on the new mic, still as a test", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()

    expect(sent("start_transcription")).toHaveLength(2)
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({
      deviceId: "mic-2",
      logTranscripts: false,
    })
    expect(transcription.testOnly()).toBe(true)
  })

  it("moves the service to a mic chosen while listening was still starting", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release()
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(transcription.testOnly()).toBe(false)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("moves the service to a mic chosen after the provider connected but before the start returned", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startTranscriptionEvents(), startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    handlers.get("stt_connected")!({ payload: { session: transcription.session(), data: null } })
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release()
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("starts again for Use System default pressed after the provider connected", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    useSettingsStore.setState({ audioDeviceId: null })
    cleanups.push(startTranscriptionEvents(), startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    handlers.get("stt_connected")!({ payload: { session: transcription.session(), data: null } })
    switchToDefaultMic()
    release()
    await starting
    await tick()

    expect(mics()).toEqual([null, null])
  })

  it("moves the test to a mic chosen while it was still starting, still as a test", async () => {
    useSermonSummaryStore.setState({ enabled: true, summaryText: "the sermon so far" })
    // The app starts the mic watch before the sermon loop.
    cleanups.push(startMicWatch(), startSermonLoop())
    const release = holdStart()
    const starting = micTest.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release()
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(transcription.testOnly()).toBe(true)
    expect(useMicTest.getState().open).toBe(true)
    // A test is not a new service, so the summary stays.
    expect(useSermonSummaryStore.getState().summaryText).toBe("the sermon so far")
  })

  it("starts again for Use System default pressed while listening was still starting", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    useSettingsStore.setState({ audioDeviceId: null })
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    switchToDefaultMic()
    release()
    await starting
    await tick()

    expect(mics()).toEqual([null, null])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("does not start again for a mic change once the start it waited on was stopped", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await transcription.stop()
    release()
    await starting
    await transcription.start()
    await tick()

    // The start after the stop already used mic-2, so nothing restarts.
    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(sent("stop_transcription")).toHaveLength(1)
  })

  it("keeps the sermon summary when the mic changes mid-service", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    useSermonSummaryStore.setState({ enabled: true, summaryText: "" })
    cleanups.push(startSermonLoop(), startMicWatch())
    await transcription.start()
    useSermonSummaryStore.setState({ summaryText: "the sermon so far" })

    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()
    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(useSermonSummaryStore.getState().summaryText).toBe("the sermon so far")

    // A stop by hand and a start within ten minutes is the same sermon, so the
    // summary carries on. After ten minutes the next start is a new sermon.
    await transcription.stop()
    await transcription.start()
    expect(useSermonSummaryStore.getState().summaryText).toBe("the sermon so far")
    await transcription.stop()
    const real = Date.now.bind(Date)
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + RESUME_WITHIN_MS + 1)
    try {
      await transcription.start()
    } finally {
      later.mockRestore()
    }
    expect(useSermonSummaryStore.getState().summaryText).toBe("")
  })

  it("keeps the sermon timer counting while a mic change restarts listening", async () => {
    sermonTimer.reset()
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.setState({ enabled: true })
    cleanups.push(startSermonLoop(), startMicWatch())
    await transcription.start()
    useTranscriptStore.setState({ connectionStatus: "connected" })
    expect(isRunning(sermonTimer.get())).toBe(true)

    // The old session has stopped and the new one is still starting.
    const finishStart = holdStart()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    // Not the operator's stop, so the count carries on through the gap.
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(transcription.stoppedByHand()).toBe(false)
    finishStart()
    await tick()
    expect(transcription.listening()).toBe(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
  })

  describe("mic lost and back from the run a mic change replaced", () => {
    let old = 0
    beforeEach(async () => {
      useSettingsDialogStore.setState({ isOpen: false })
      useAudioStore.setState({ sourceLost: false })
      vi.mocked(notify.success).mockClear()
      cleanups.push(startTranscriptionEvents(), startMicWatch())
      await transcription.start()
      old = transcription.session()
      useSettingsStore.setState({ audioDeviceId: "mic-2" })
      await tick()
      expect(mics()).toEqual(["mic-1", "mic-2"])
      expect(transcription.session()).not.toBe(old)
    })

    it("leaves the new mic alone when the old run reports its mic lost late", () => {
      handlers.get("audio_source_lost")!({ payload: { session: old, data: null } })

      expect(useAudioStore.getState().sourceLost).toBe(false)
      expect(island.get().problem).toBeNull()
    })

    it("keeps a real loss up when the old run reports its mic back late", () => {
      emit("audio_source_lost", null)
      expect(useAudioStore.getState().sourceLost).toBe(true)

      handlers.get("audio_source_recovered")!({ payload: { session: old, data: null } })

      expect(useAudioStore.getState().sourceLost).toBe(true)
      expect(island.get().problem?.title).toBe("Hark can't hear the sermon")
      expect(island.get().problemSaid).not.toBe("Mic is back")

      emit("audio_source_recovered", null)
      expect(useAudioStore.getState().sourceLost).toBe(false)
      expect(island.get().problemSaid).toBe("Mic is back")
    })
  })

  it("says once when Mic boost didn't reach the mic, and takes it back when it does", async () => {
    vi.mocked(notify.error).mockClear()
    vi.mocked(notify.clear).mockClear()
    vi.spyOn(console, "error").mockImplementation(() => {})
    cleanups.push(startMicWatch())
    await tick()
    failing.set("set_mic_gain", "no answer")
    useSettingsStore.setState({ gain: 1.4 })
    useSettingsStore.setState({ gain: 1.7 })
    await tick()
    // Only for the boost the slider shows now.
    expect(vi.mocked(notify.error).mock.calls).toEqual([
      ["Mic boost didn't take effect", expect.objectContaining({ id: "mic-boost" })],
    ])

    failing.clear()
    useSettingsStore.setState({ gain: 1.8 })
    await tick()
    expect(notify.clear).toHaveBeenLastCalledWith("mic-boost")
    vi.mocked(console.error).mockRestore()
  })

  it("says nothing about a boost that failed once a newer one is on its way", async () => {
    vi.mocked(notify.error).mockClear()
    vi.spyOn(console, "error").mockImplementation(() => {})
    cleanups.push(startMicWatch())
    await tick()
    failing.set("set_mic_gain", "no answer")
    useSettingsStore.setState({ gain: 1.4 })
    failing.clear()
    useSettingsStore.setState({ gain: 1.7 })
    await tick()
    expect(notify.error).not.toHaveBeenCalled()
    vi.mocked(console.error).mockRestore()
  })

  it("says when the mic check can't open the mic, and tries again", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      cleanups.push(startMicWatch())
      const check = (n: number) => sent("start_mic_check")[n]?.[1]?.check as number
      const end = (id: number) => handlers.get("mic_check_ended")!({ payload: id })

      // The end of a check that was replaced is ignored.
      end(check(0) - 1)
      expect(useMicCheck.getState().failed).toBe(false)
      end(check(0))
      expect(useMicCheck.getState().failed).toBe(true)

      vi.advanceTimersByTime(2000)
      expect(sent("start_mic_check")).toHaveLength(2)
      handlers.get("mic_check_opened")!({ payload: check(1) })
      expect(useMicCheck.getState().failed).toBe(false)

      // Leaving the section clears it and stops trying.
      end(check(1))
      useSettingsDialogStore.setState({ isOpen: false })
      expect(useMicCheck.getState().failed).toBe(false)
      vi.advanceTimersByTime(10_000)
      expect(sent("start_mic_check")).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the mic off when Sermon goes off while a mic change restarts its listening", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    micChangeStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(transcription.listening()).toBe(false)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
  })

  it("turns Sermon back off when it joins a mic change whose stop fails", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    micChangeStop("IPC bridge closed")
    await tick()

    // The restart's start never went out, so Sermon is off and the next click tries again.
    expect(transcription.unconfirmed()).toBe(true)
    expect(sent("start_transcription")).toHaveLength(1)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
    await transcription.stop()
  })

  it("turns Sermon back off when it joins a mic change whose start the backend refuses", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    failing.set("start_transcription", "Microphone is busy")
    micChangeStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(2)
    expect(transcription.listening()).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
  })

  it("keeps Sermon on when listening is started by hand while the mic change it joined is stopping", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    // Start pressed in the island while the mic change's stop is out. The
    // mic change then starts nothing, and the start by hand listens.
    void transcription.start()
    micChangeStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(2)
    expect(transcription.listening()).toBe(true)
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    await transcription.stop()
  })

  it("turns Sermon off when a refused mic change start lands after Sermon went off and on again", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    const finishResume = holdStart()
    micChangeStop()
    await tick()
    expect(transcription.starting()).toBe(true)

    // Off and on again while the new mic's start is out. The second click
    // finds a start on its way and leaves it to the restart.
    sermon.toggle()
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    finishResume("Microphone is busy")
    await tick()

    expect(transcription.listening()).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
  })

  it("turns a Sermon already on back off when the mic change's start is refused", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startSermonLoop(), startMicWatch())
    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)

    failing.set("start_transcription", "Microphone is busy")
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(transcription.listening()).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)

    // The next click starts listening again.
    failing.clear()
    sermon.toggle()
    await tick()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("turns a Sermon already on back off when the mic change's stop fails", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startSermonLoop(), startMicWatch())
    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)

    failing.set("stop_transcription", "IPC bridge closed")
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()

    expect(transcription.unconfirmed()).toBe(true)
    expect(sent("start_transcription")).toHaveLength(1)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
    failing.clear()
    await transcription.stop()
  })

  it("keeps Sermon on through a provider error mid-service and a stop by hand", async () => {
    cleanups.push(startSermonLoop(), startTranscriptionEvents())
    sermon.toggle()
    await tick()

    // The provider reports an error but keeps listening.
    emit("stt_error", "slow network")
    expect(useTranscriptStore.getState().connectionStatus).toBe("error")
    expect(useSermonSummaryStore.getState().enabled).toBe(true)

    // A stop by hand leaves the Sermon toggle as it was.
    await transcription.stop()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
  })

  it("keeps Sermon on when the provider ends with an error, and carries on when listening starts", async () => {
    cleanups.push(startSermonLoop(), startTranscriptionEvents())
    sermon.toggle()
    await tick()
    emit("stt_connected", null)
    expect(useTranscriptStore.getState().connectionStatus).toBe("connected")

    emit("stt_ended", { error: "connection reset", translation_id: 1, revision: 1 })
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(useTranscriptStore.getState().connectionStatus).toBe("error")
    expect(useSermonSummaryStore.getState().enabled).toBe(true)

    await transcription.start()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
  })

  it("keeps Sermon on when Deepgram drops the link and then reports an error", async () => {
    cleanups.push(startSermonLoop(), startTranscriptionEvents())
    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().connectionStatus).toBe("connecting")

    // What Deepgram sends for a bad key or no network before it falls back
    // to REST: the start went through, so this is not a refusal.
    emit("stt_disconnected", null)
    emit("stt_error", "401 Unauthorized")
    expect(useTranscriptStore.getState().connectionStatus).toBe("error")
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    await transcription.stop()
  })

  it("turns Sermon off when a start by hand after a stop by hand is refused", async () => {
    cleanups.push(startSermonLoop())
    sermon.toggle()
    await tick()
    await transcription.stop()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)

    // Start pressed during the songs with no key: the backend turns it down.
    failing.set("start_transcription", "No Deepgram key")
    await transcription.start().catch(() => {})
    expect(transcription.listening()).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
  })

  it("keeps Sermon on after a stop by hand while its start is still out", async () => {
    cleanups.push(startSermonLoop())
    const release = holdStart()
    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().connectionStatus).toBe("connecting")

    await transcription.stop()
    release()
    await tick()
    expect(transcription.listening()).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
  })

  it("keeps Sermon on when Test mic can't start", async () => {
    cleanups.push(startSermonLoop())
    useSermonSummaryStore.setState({ enabled: true })
    failing.set("start_transcription", "no mic")
    await micTest.start()

    expect(useMicTest.getState().open).toBe(false)
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
  })

  it("keeps listening started by hand when Sermon goes on and off while a mic change restarts it", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    sermon.toggle()
    micChangeStop()
    await tick()

    // The mic change started listening again on the new mic. Sermon did not start its own.
    expect(mics()).toEqual(["mic-1", "mic-2"])

    sermon.toggle()
    await tick()
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("leaves the service alone when Test mic reopens after a service start replaced a mic change", async () => {
    cleanups.push(startTranscriptionEvents(), startMicWatch())
    await micTest.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    useSettingsDialogStore.setState({ isOpen: false })
    const service = transcription.start()
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
    await micTest.start()
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: false })

    micChangeStop()
    await service
    await tick()
    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(transcription.testOnly()).toBe(false)
    hear("the service goes on")

    useSettingsDialogStore.setState({ isOpen: false })
    await tick()
    expect(useMicTest.getState().open).toBe(false)
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(words()).toEqual(["the service goes on"])
  })

  it("closes a test that joined a mic change when the operator stops listening during it", async () => {
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
    await micTest.start()
    expect(useMicTest.getState()).toMatchObject({ open: true, ownsListening: false })
    await transcription.stop()
    micChangeStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(transcription.listening()).toBe(false)
    expect(useMicTest.getState().open).toBe(false)
  })

  it("starts the service when Sermon goes on while a mic change restarts a test that has since closed", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    expect(transcription.testOnly()).toBe(true)

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const micChangeStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    // Closing Settings ends the test, so the mic change will not start it again.
    useSettingsDialogStore.setState({ isOpen: false })
    sermon.toggle()
    micChangeStop()
    await tick()

    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({ test: false })
    expect(transcription.testOnly()).toBe(false)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("still moves to a new mic after a mic change whose stop threw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    useSettingsDialogStore.setState({ isOpen: false })
    cleanups.push(startMicWatch())
    await transcription.start()

    const stop = vi
      .spyOn(transcription, "stopToRestart")
      .mockRejectedValueOnce(new Error("bridge gone"))
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()
    stop.mockRestore()

    useSettingsStore.setState({ audioDeviceId: "mic-3" })
    await tick()

    expect(sent("stop_transcription")).toHaveLength(1)
    expect(mics()).toEqual(["mic-1", "mic-3"])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("does not start listening again when the operator stops it during a mic change", async () => {
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const firstStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    await transcription.stop()
    firstStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })
})

describe("a mic picked while a start is out that then fails", () => {
  beforeEach(() => {
    vi.mocked(notify.error).mockClear()
    useSettingsDialogStore.setState({ isOpen: false })
  })

  it("starts again on the new mic, and says nothing about the failed one", async () => {
    cleanups.push(startTranscriptionEvents(), startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(transcription.testOnly()).toBe(false)
    expect(notify.error).not.toHaveBeenCalled()
  })

  it("keeps Sermon on and its stop working across the retry", async () => {
    cleanups.push(startTranscriptionEvents(), startMicWatch(), startSermonLoop())
    const release = holdStart()
    sermon.toggle()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("Microphone is busy")
    await tick()
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)

    sermon.toggle()
    await tick()
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })

  it("retries a test as a test", async () => {
    cleanups.push(startMicWatch())
    useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
    const release = holdStart()
    const starting = micTest.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(transcription.testOnly()).toBe(true)
    expect(useMicTest.getState().open).toBe(true)
  })

  it("does not retry when the mic did not change", async () => {
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1"])
    expect(notify.error).toHaveBeenCalledTimes(1)
  })

  it("tries once only: a retry that fails too says so and stops", async () => {
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    failing.set("start_transcription", "Microphone is busy")
    release("Microphone is busy")
    await starting
    await tick()
    await tick()

    expect(mics()).toEqual(["mic-1", "mic-2"])
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    expect(notify.error).toHaveBeenCalledTimes(1)
  })

  it("retries for a mic change back to the system default", async () => {
    useSettingsStore.setState({ audioDeviceId: null })
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    switchToDefaultMic()
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual([null, null])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("does not retry a start that failed for a missing Deepgram key", async () => {
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("No Deepgram API key set")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1"])
  })

  it("leaves a failed setup start to setup, which says the error itself", async () => {
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start({ ownErrors: true })
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("Microphone is busy")
    expect(await starting).not.toBe("held")
    await tick()

    expect(mics()).toEqual(["mic-1"])
  })

  it("does not retry when a stop lands as the failure is reported", async () => {
    cleanups.push(startMicWatch())
    // Stops listening as the failed start settles, as closing Settings ends a test.
    cleanups.push(
      useTranscriptStore.subscribe((s, prev) => {
        if (s.connectionStatus === "disconnected" && prev.connectionStatus === "connecting")
          void transcription.stop()
      }),
    )
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1"])
  })

  it("does not retry once the operator stopped the start", async () => {
    cleanups.push(startMicWatch())
    const release = holdStart()
    const starting = transcription.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await transcription.stop()
    release("Microphone is busy")
    await starting
    await tick()

    expect(mics()).toEqual(["mic-1"])
  })
})
