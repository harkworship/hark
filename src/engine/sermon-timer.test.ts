// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { isRunning } from "@/lib/sermon-timer"
import { useAudioStore } from "@/stores/audio-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "./island"
import { micTest } from "./mic"
import { notify } from "./notify"
import { startSermonLoop } from "./sermon"
import { sermonTimer, subscribeSermonClock } from "./sermon-timer"
import { startTranscriptionEvents, transcription } from "./transcription"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => void handlers.delete(event))
  },
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

const MIN = 60_000
let stop: () => void
let stopEvents: () => void

/** The backend sends an event, as the speech provider does. */
const emit = (event: string, payload: unknown = null) => handlers.get(event)!({ payload })

beforeEach(async () => {
  // Whether the operator stopped listening outlives a test in the
  // transcription module. Two restarts leave no Test mic session current and
  // no stop by hand, so a stop in this test reads the same in any order.
  await transcription.stopToRestart()
  await transcription.stopToRestart()
  vi.useFakeTimers({ now: 0 })
  island.reset()
  sermonTimer.reset()
  useSermonSummaryStore.setState({ enabled: false })
  useSermonSummaryStore.getState().reset()
  useTranscriptStore.setState({
    isTranscribing: false,
    connectionStatus: "disconnected",
    segments: [],
  })
  useAudioStore.setState({ sourceLost: false })
  stop = startSermonLoop()
  stopEvents = startTranscriptionEvents()
})

afterEach(() => {
  stop()
  stopEvents()
  useSermonSummaryStore.setState({ enabled: false })
  useTranscriptStore.setState({ isTranscribing: false })
  vi.useRealTimers()
})

const time = () => sermonTimer.elapsed()
/** Listening starts and connects, or stops. */
const listen = (on: boolean) =>
  useTranscriptStore.setState({
    isTranscribing: on,
    connectionStatus: on ? "connected" : "disconnected",
  })
/** The Sermon toggle: it turns on, then listening starts, or it turns off, then listening stops. */
const sermonOn = (on: boolean) => {
  useSermonSummaryStore.setState({ enabled: on })
  listen(on)
}

describe("sermon timer", () => {
  it("starts once Sermon is on and the service is heard", () => {
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(false)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(3 * MIN)
    expect(time()).toBe(3 * MIN)
  })

  it("pauses when Sermon goes off and resumes when it is back within ten minutes", () => {
    sermonOn(true)
    vi.advanceTimersByTime(MIN)
    sermonOn(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(9 * MIN)
    expect(time()).toBe(MIN)

    sermonOn(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(2 * MIN)
  })

  it("starts a new count after a long gap, such as a second service, with Undo", () => {
    const info = vi.spyOn(notify, "info")
    sermonOn(true)
    vi.advanceTimersByTime(40 * MIN)
    sermonOn(false)
    vi.advanceTimersByTime(60 * MIN)

    sermonOn(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(0)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)

    const [title, options] = info.mock.calls.at(-1)!
    expect(title).toBe("Sermon timer started again")
    expect(options?.detail).toBe("It had 40:00 from before.")
    // Up for 20 seconds, as long as the summary's save offer.
    expect(options?.ms).toBe(20_000)
    // Undo gives back the 40 minutes and the count keeps running.
    options!.action!.run()
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(41 * MIN)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(42 * MIN)
    info.mockRestore()
  })

  it("starts a new count with the summary when listening stops and starts again later, Sermon on", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    listen(false)
    // Sermon is still on, so this may be a drop: the count carries on for now.
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(11 * MIN)
    // Nothing came back in ten minutes, so it stops where listening stopped.
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(30 * MIN)

    listen(true)
    // The summary started a new sermon, and so did the timer.
    expect(useSermonSummaryStore.getState().paragraphs).toEqual([])
    expect(time()).toBe(0)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)
  })

  it("carries on with the summary after a short stop with Sermon on, counting the gap", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("First half.", ["First half."], 0, 1)
    vi.advanceTimersByTime(20 * MIN)
    listen(false)
    vi.advanceTimersByTime(2 * MIN)
    listen(true)
    expect(useSermonSummaryStore.getState().paragraphs).toEqual(["First half."])
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(23 * MIN)
  })

  it("counts a 45 second connection drop, as the preacher carried on", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    useTranscriptStore.setState({ connectionStatus: "disconnected" })
    // The face keeps counting through the drop.
    vi.advanceTimersByTime(30_000)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(20 * MIN + 30_000)
    vi.advanceTimersByTime(15_000)
    useTranscriptStore.setState({ connectionStatus: "connected" })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN + 45_000)
  })

  it("stops a dropped count where the drop began once ten minutes pass, then resumes it", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_disconnected")
    vi.advanceTimersByTime(10 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
    vi.advanceTimersByTime(5 * MIN)
    // Still the same sermon: listening never stopped. The count resumes.
    useTranscriptStore.setState({ connectionStatus: "connected" })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN)
  })

  it("keeps counting after a provider error while the words keep coming", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    // Deepgram fell back to REST, or Whisper had one bad pass. No new
    // "connected" comes, but listening carries on.
    emit("stt_error", "Hybrid mode")
    expect(useTranscriptStore.getState().connectionStatus).toBe("error")
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(MIN)
      emit("transcript_final", { text: "and so we go on", is_final: true, confidence: 1 })
    }
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(35 * MIN)
  })

  it("keeps a drop going when the REST fallback after it fails, until words come", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    // Deepgram drops, runs out of reconnects and goes to REST, which fails.
    emit("stt_disconnected")
    emit("stt_error", "Max reconnection attempts reached")
    emit("stt_error", "Connection unstable, switching to Hybrid mode")
    vi.advanceTimersByTime(10 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
    // A REST pass works at last. The same sermon resumes.
    emit("transcript_final", { text: "and so we go on", is_final: true, confidence: 1 })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN)
  })

  it("drops when the REST fallback fails after it sent words, and stops the count after ten minutes", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_disconnected")
    emit("stt_error", "Max reconnection attempts reached")
    emit("stt_error", "Connection unstable, switching to Hybrid mode")
    // The first REST pass works: the fallback says connected, then its words.
    emit("stt_connected")
    emit("transcript_final", { text: "and so we go on", is_final: true, confidence: 1 })
    vi.advanceTimersByTime(5 * MIN)
    expect(time()).toBe(25 * MIN)

    // A pass fails and the next works three minutes later. The count carries on through it.
    emit("stt_disconnected")
    vi.advanceTimersByTime(3 * MIN)
    emit("stt_connected")
    vi.advanceTimersByTime(2 * MIN)
    expect(time()).toBe(30 * MIN)

    // Then it fails for good. The count stops where the words stopped.
    emit("stt_disconnected")
    vi.advanceTimersByTime(15 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(30 * MIN)
  })

  it("pauses at once when the operator stops listening with Sermon on", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    await transcription.stop()
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
    vi.advanceTimersByTime(5 * MIN)
    expect(time()).toBe(20 * MIN)

    // Listening again within ten minutes carries on the same count.
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN)
  })

  it("stops at the drop on a hand stop that comes after ten minutes the window slept through", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_disconnected")
    // A hidden window can hold timers back, so the drop's own timer has not run.
    const later = performance.now() + 12 * MIN
    const clockNow = vi.spyOn(performance, "now").mockReturnValue(later)
    await transcription.stop()
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
    clockNow.mockRestore()
  })

  it("keeps the ten minute rule when the provider ends listening, not the operator", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_ended", "The connection closed")
    vi.advanceTimersByTime(5 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(25 * MIN)
    vi.advanceTimersByTime(5 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
  })

  it("counts the gap when listening restarts for a new mic", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    await transcription.stopToRestart()
    vi.advanceTimersByTime(2_000)
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN + 2_000)
  })

  it("gives the clock back to Sermon on Undo of a Reset, so Sermon off pauses it", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    const was = sermonTimer.reset()
    sermonTimer.restore(was)
    vi.advanceTimersByTime(10 * MIN)
    sermonOn(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(30 * MIN)
    expect(time()).toBe(30 * MIN)
  })

  it("catches up on Undo with a Sermon off or a drop that came while reset", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    let was = sermonTimer.reset()
    vi.advanceTimersByTime(MIN)
    sermonOn(false)
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    // Paused where Sermon went off.
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(21 * MIN)

    sermonOn(true)
    vi.advanceTimersByTime(MIN)
    was = sermonTimer.reset()
    emit("stt_disconnected")
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    expect(isRunning(sermonTimer.get())).toBe(true)
    // Nothing back ten minutes after the drop: the count stops where it began.
    vi.advanceTimersByTime(9 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(22 * MIN)
  })

  it("stops a count at once on Undo when its drop ran out while it was reset", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    const was = sermonTimer.reset()
    emit("stt_disconnected")
    vi.advanceTimersByTime(12 * MIN)
    sermonTimer.restore(was)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
  })

  it("leaves out a Sermon off while it was reset when Undo puts the count back", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    const was = sermonTimer.reset()
    sermonOn(false)
    vi.advanceTimersByTime(10_000)
    sermonOn(true)
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(21 * MIN)
  })

  it("counts a drop that came back while it was reset when Undo puts the count back", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    const was = sermonTimer.reset()
    emit("stt_disconnected")
    vi.advanceTimersByTime(MIN)
    emit("stt_connected")
    vi.advanceTimersByTime(15 * MIN)
    sermonTimer.restore(was)
    // The preacher carried on through the drop, and it came back in time.
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(36 * MIN)
  })

  it("resumes a paused count on Undo when Sermon came back on while it was reset", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    sermonOn(false)
    const was = sermonTimer.reset()
    vi.advanceTimersByTime(MIN)
    sermonOn(true)
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(21 * MIN)
  })

  it("lets the operator pause a count during a drop, and keeps it paused when hearing comes back", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    useTranscriptStore.setState({ connectionStatus: "disconnected" })
    vi.advanceTimersByTime(30_000)
    sermonTimer.pause()
    vi.advanceTimersByTime(30_000)
    useTranscriptStore.setState({ connectionStatus: "connected" })
    vi.advanceTimersByTime(10 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN + 30_000)
  })

  it("pauses a dropped count where the face stands when Sermon goes off", () => {
    sermonOn(true)
    vi.advanceTimersByTime(20 * MIN)
    useAudioStore.setState({ sourceLost: true })
    vi.advanceTimersByTime(MIN)
    useSermonSummaryStore.setState({ enabled: false })
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(21 * MIN)
    vi.advanceTimersByTime(10 * MIN)
    expect(time()).toBe(21 * MIN)
  })

  it("pauses where the face stands when the operator stops listening after the mic is lost", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("audio_source_lost")
    vi.advanceTimersByTime(3 * MIN)
    await transcription.stop()
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(23 * MIN)
    vi.advanceTimersByTime(10 * MIN)
    expect(time()).toBe(23 * MIN)
  })

  it("pauses where the face stands when the operator stops listening after the connection drops", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_disconnected")
    vi.advanceTimersByTime(45_000)
    await transcription.stop()
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN + 45_000)
  })

  it("keeps the ten minute rule when Test mic starts and stops after the provider ended", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(20 * MIN)
    emit("stt_ended", "The connection closed")
    vi.advanceTimersByTime(2 * MIN)
    await micTest.start()
    emit("stt_connected")
    vi.advanceTimersByTime(10_000)
    await micTest.stop()
    // Closing the test is not the operator stopping the service.
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(22 * MIN + 10_000)
    vi.advanceTimersByTime(8 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(20 * MIN)
  })

  it("does not count while a start never connected and only reports an error", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    // A Deepgram key that fails: no "connected", only an error.
    emit("stt_error", "401 Unauthorized")
    vi.advanceTimersByTime(5 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(0)
  })

  it("starts when words come on Deepgram's fallback with no connected at all", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    // WebSockets are blocked, so Deepgram goes to REST from the first second.
    emit("stt_error", "Hybrid mode")
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    emit("transcript_final", { text: "good morning church", is_final: true, confidence: 1 })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(4 * MIN)
    expect(time()).toBe(4 * MIN)

    // The next start begins unheard again until it sends words or connects.
    await transcription.stop()
    await transcription.start()
    emit("stt_error", "401 Unauthorized")
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
  })

  it("counts an error only for the session that connected, not the next start", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await transcription.start()
    emit("stt_connected")
    vi.advanceTimersByTime(5 * MIN)
    emit("stt_error", "Hybrid mode")
    vi.advanceTimersByTime(5 * MIN)
    expect(time()).toBe(10 * MIN)

    await transcription.stop()
    await transcription.start()
    emit("stt_error", "401 Unauthorized")
    vi.advanceTimersByTime(5 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(10 * MIN)
  })

  it("keeps counting the same sermon when Sermon is back within ten minutes while listening carries on", () => {
    // Listening was started by hand, so Sermon off leaves it running.
    listen(true)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(10 * MIN)
    useSermonSummaryStore.setState({ enabled: false })
    vi.advanceTimersByTime(9 * MIN)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(11 * MIN)
  })

  it("starts a new count when Sermon is back after ten minutes while listening carries on", () => {
    listen(true)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(10 * MIN)
    useSermonSummaryStore.setState({ enabled: false })
    vi.advanceTimersByTime(15 * MIN)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)
  })

  it("shows the save offer and the timer's Undo in turn when both go up at once", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(false)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(11 * MIN)
    expect(island.get().notice).toBeNull()

    sermonOn(true)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(19_000)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(1000)
    // The Undo gets its own 20 seconds once the offer is done.
    expect(island.get().notice).toMatchObject({
      title: "Sermon timer started again",
      action: { label: "Undo" },
    })
    vi.advanceTimersByTime(19_000)
    expect(island.get().notice?.title).toBe("Sermon timer started again")
    vi.advanceTimersByTime(1000)
    expect(island.get().notice).toBeNull()
  })

  it("keeps an error up when a new sermon starts, then shows the offer and the Undo in turn", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(false)
    // The operator lets the first offer go.
    island.clearNotice(island.get().notice!.id)
    vi.advanceTimersByTime(11 * MIN)

    island.notify({ tone: "error", title: "Output lost" })
    sermonOn(true)
    // Neither the offer nor the timer's notice replaces the error.
    expect(island.get().notice?.title).toBe("Output lost")
    vi.advanceTimersByTime(9_999)
    expect(island.get().notice?.title).toBe("Output lost")
    vi.advanceTimersByTime(1)
    expect(island.get().notice).toMatchObject({
      title: "Sermon summary is ready",
      action: { label: "Save" },
    })
    vi.advanceTimersByTime(20_000)
    expect(island.get().notice).toMatchObject({
      title: "Sermon timer started again",
      action: { label: "Undo" },
    })
    vi.advanceTimersByTime(20_000)
    expect(island.get().notice).toBeNull()
  })

  it("keeps the Undo and the old points when Save on the offer fails", async () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(false)
    vi.advanceTimersByTime(11 * MIN)
    sermonOn(true)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")

    // Save, as the island presses it: the offer goes, the Undo comes up, and
    // the write fails while the Undo is up.
    vi.mocked(save).mockResolvedValueOnce("/locked/summary.md")
    vi.mocked(writeTextFile).mockRejectedValueOnce(new Error("denied"))
    const offer = island.get().notice!
    island.clearNotice(offer.id)
    offer.action!.run()
    expect(island.get().notice?.title).toBe("Sermon timer started again")
    await vi.advanceTimersByTimeAsync(0)

    // The failure has the offer's 20 seconds, with its own Save.
    expect(island.get().notice).toMatchObject({
      title: "Summary was not saved",
      action: { label: "Save" },
    })
    vi.advanceTimersByTime(19_999)
    expect(island.get().notice?.title).toBe("Summary was not saved")
    vi.advanceTimersByTime(1)

    // Then the Undo comes back, and after it the offer with the old points.
    const undo = island.get().notice!
    expect(undo).toMatchObject({ title: "Sermon timer started again", action: { label: "Undo" } })
    undo.action!.run()
    expect(time()).toBe(30 * MIN + 20_000)
    vi.advanceTimersByTime(20_000)
    expect(island.get().notice).toMatchObject({
      title: "Sermon summary is ready",
      action: { label: "Save" },
    })
  })

  it("keeps counting true time when the system clock is changed", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(10 * MIN)
    // A time sync or a hand change sets the clock back an hour, then on two.
    vi.setSystemTime(Date.now() - 60 * MIN)
    expect(time()).toBe(10 * MIN)
    vi.advanceTimersByTime(MIN)
    vi.setSystemTime(Date.now() + 120 * MIN)
    expect(time()).toBe(11 * MIN)
  })

  it("leaves a clock the operator started by hand running", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(true)
    expect(time()).toBe(30 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(true)
  })

  it("keeps a clock started by hand running when listening stops", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(5 * MIN)
    sermonOn(true)
    vi.advanceTimersByTime(5 * MIN)
    listen(false)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(5 * MIN)
    expect(time()).toBe(15 * MIN)
  })

  it("pauses only a count it started, and leaves one paused by hand until a new sermon", () => {
    sermonOn(true)
    vi.advanceTimersByTime(5 * MIN)
    useSermonSummaryStore.setState({ enabled: false })
    expect(isRunning(sermonTimer.get())).toBe(false)
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(true)

    // Paused by hand: a short drop and return does not start it again.
    sermonTimer.pause()
    listen(false)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(5 * MIN)

    // A new sermon starts a count of its own, which the loop holds again.
    listen(false)
    vi.advanceTimersByTime(11 * MIN)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(0)
    useSermonSummaryStore.setState({ enabled: false })
    expect(isRunning(sermonTimer.get())).toBe(false)
  })

  it("counts only once the service connects with the mic heard", () => {
    useSermonSummaryStore.setState({ enabled: true })
    useAudioStore.setState({ sourceLost: true })
    // The start replied, but the mic can't open and the provider is not connected.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connecting" })
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    useTranscriptStore.setState({ connectionStatus: "connected" })
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)

    useAudioStore.setState({ sourceLost: false })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)
  })

  it("stops at the loss when the mic is lost for long, and resumes on the same sermon", () => {
    const info = vi.spyOn(notify, "info")
    sermonOn(true)
    const generation = useSermonSummaryStore.getState().generation
    vi.advanceTimersByTime(10 * MIN)
    useAudioStore.setState({ sourceLost: true })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(15 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(10 * MIN)
    useAudioStore.setState({ sourceLost: false })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(11 * MIN)
    expect(useSermonSummaryStore.getState().generation).toBe(generation)
    expect(info).not.toHaveBeenCalledWith("Sermon timer started again", expect.anything())

    // A short loss is counted: the preacher carried on.
    useAudioStore.setState({ sourceLost: true })
    vi.advanceTimersByTime(MIN)
    useAudioStore.setState({ sourceLost: false })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(13 * MIN)
    info.mockRestore()
  })

  it("pauses, resumes and resets", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(2 * MIN)
    sermonTimer.toggle()
    vi.advanceTimersByTime(10 * MIN)
    expect(time()).toBe(2 * MIN)
    sermonTimer.toggle()
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(3 * MIN)

    sermonTimer.reset()
    expect(time()).toBe(0)
    expect(isRunning(sermonTimer.get())).toBe(false)
  })

  it("puts a reset clock back on Undo, still running", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(5 * MIN)
    const was = sermonTimer.reset()
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    expect(time()).toBe(6 * MIN)
  })

  it("tells listeners only when the clock really changes", () => {
    const heard = vi.fn()
    const off = subscribeSermonClock(heard)
    sermonTimer.pause()
    sermonTimer.start()
    sermonTimer.start()
    off()
    sermonTimer.pause()
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
