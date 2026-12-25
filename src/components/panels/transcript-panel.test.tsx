// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Calls wait until the test ends, so a start still in flight does not hold the
// engine's busy flag into the next test.
const waiting: (() => void)[] = []
const mockInvoke = vi.fn<(...args: unknown[]) => Promise<void>>(
  () => new Promise((resolve) => waiting.push(resolve)),
)

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}))

/** Every line the panel works out the verse references of, which is each one it draws. */
const drawn = vi.hoisted(() => vi.fn<(text: string) => void>())
vi.mock("@/lib/verse-refs", async (load) => {
  const real = await load<typeof import("@/lib/verse-refs")>()
  return { ...real, splitVerseRefs: (text: string) => (drawn(text), real.splitVerseRefs(text)) }
})

/** Counts how often the piece itself redraws, which its header always does with it. */
const headerDrawn = vi.hoisted(() => vi.fn())
vi.mock("@/components/ui/panel-header", async (load) => {
  const real = await load<typeof import("@/components/ui/panel-header")>()
  const PanelHeader: typeof real.PanelHeader = (props) => (headerDrawn(), real.PanelHeader(props))
  return { ...real, PanelHeader }
})

import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { TranscriptSegment } from "@/types"
import { TranscriptPanel } from "./transcript-panel"

/** Open More and find the item, which is where Start and Stop live now. */
function menuItem(label: string) {
  const more = document.querySelector<HTMLElement>('[aria-label="Transcript options"]')!
  act(() => {
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (el) => el.textContent === label,
  )
  act(() => {
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    )
  })
  return item
}

/** Choose a More item, the way an operator would. */
async function choose(label: string) {
  const more = document.querySelector<HTMLElement>('[aria-label="Transcript options"]')!
  act(() => {
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (el) => el.textContent === label,
  )!
  await act(async () => item.click())
}

describe("transcript lines", () => {
  it("draws only the new line when one arrives, however many there are", async () => {
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    const line = (n: number) =>
      ({ id: `s${n}`, text: `John 3:${n}`, timestamp: n }) as unknown as TranscriptSegment
    useTranscriptStore.setState({ segments: Array.from({ length: 100 }, (_, i) => line(i + 1)) })
    await act(async () => root.render(<TranscriptPanel />))
    expect(document.querySelectorAll("[data-ref]")).toHaveLength(100)

    drawn.mockClear()
    await act(async () => useTranscriptStore.getState().addSegment(line(101)))
    expect(document.querySelectorAll("[data-ref]")).toHaveLength(101)
    expect(drawn.mock.calls).toEqual([["John 3:101"]])

    act(() => root.unmount())
    useTranscriptStore.setState({ segments: [] })
  })

  it("can be copied, though a drag in the desk's gaps marks nothing", async () => {
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    const line = { id: "a", text: "Grace and peace", timestamp: 0 }
    useTranscriptStore.setState({ segments: [line] as TranscriptSegment[] })
    await act(async () => root.render(<TranscriptPanel />))
    const words = [...host.querySelectorAll("p")].find((p) => p.textContent === "Grace and peace")!
    expect(words.closest(".select-text")).not.toBeNull()
    act(() => root.unmount())
    useTranscriptStore.setState({ segments: [] })
  })
})

describe("the short sermon summary under the transcript", () => {
  it("counts each line heard and leaves the rest of the piece alone", async () => {
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    const line = (id: string, text: string) =>
      ({ id, text, timestamp: 1 }) as unknown as TranscriptSegment
    useTranscriptStore.setState({ segments: [line("a", "Let us pray")] })
    useSermonSummaryStore.setState({ enabled: true, firstSegment: 0, wordsAtStop: null })
    await act(async () => root.render(<TranscriptPanel />))
    expect(document.body.textContent).toContain("3 words heard")

    headerDrawn.mockClear()
    await act(async () => useTranscriptStore.getState().addSegment(line("b", "Amen and amen")))
    expect(document.body.textContent).toContain("6 words heard")
    expect(headerDrawn).not.toHaveBeenCalled()

    act(() => root.unmount())
    useTranscriptStore.setState({ segments: [] })
    useSermonSummaryStore.setState({ enabled: false })
  })

  it.each([
    ["summaries are off", () => useSettingsStore.setState({ summariesEnabled: false })],
    ["there is no account", () => useCloudStore.setState({ phase: "signedOut" })],
  ])("isn't waited for while %s, and keeps the points it has", async (_, stop) => {
    const root = createRoot(document.body.appendChild(document.createElement("div")))
    const refresh = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Refresh")
    useSermonSummaryStore.setState({ enabled: true, paragraphs: [] })
    await act(async () => root.render(<TranscriptPanel />))
    expect(refresh()?.disabled).toBe(false)

    act(stop)
    expect(document.body.textContent).not.toContain("Sermon summary")
    act(() => useSermonSummaryStore.setState({ paragraphs: ["Grace is given."] }))
    expect(document.body.textContent).toContain("Grace is given.")
    expect(refresh()?.disabled).toBe(true)

    act(() => root.unmount())
    useSermonSummaryStore.setState({ enabled: false, paragraphs: [] })
    useSettingsStore.setState({ summariesEnabled: true })
    useCloudStore.setState({ phase: "unknown" })
  })
})

describe("transcript panel start and stop", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockInvoke.mockClear()
    useTranscriptStore.setState({
      isTranscribing: false,
      isStarting: false,
      connectionStatus: "disconnected",
    })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<TranscriptPanel />))
  })

  afterEach(async () => {
    act(() => root.unmount())
    await act(async () => waiting.splice(0).forEach((resolve) => resolve()))
  })

  it("lets the operator cancel a start that is still connecting", async () => {
    await choose("Start listening")
    expect(useTranscriptStore.getState().connectionStatus).toBe("connecting")
    expect(menuItem("Start listening")).toBeUndefined()

    mockInvoke.mockResolvedValueOnce(undefined)
    await choose("Stop listening")

    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
    expect(useTranscriptStore.getState().connectionStatus).toBe("disconnected")
    expect(menuItem("Start listening")).toBeDefined()
  })

  it("keeps Stop while a start that already connected waits for its reply", async () => {
    await choose("Start listening")
    // stt_connected for this session lands before start_transcription replies.
    act(() => useTranscriptStore.getState().setConnectionStatus("connected"))

    expect(menuItem("Start listening")).toBeUndefined()
    expect(menuItem("Stop listening")).toBeDefined()
  })
})

function segment(text: string): TranscriptSegment {
  return { id: text, text, is_final: true, confidence: 1, words: [], timestamp: 0 }
}

describe("transcript scroll", () => {
  let root: Root

  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
  const say = (text: string) => act(() => useTranscriptStore.getState().addSegment(segment(text)))
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <TranscriptPanel />
        </Activity>,
      ),
    )
  const box = () =>
    document.querySelector<HTMLElement>('[data-slot="transcript-panel"] .overflow-y-auto')!
  function scrollTo(top: number) {
    box().scrollTop = top
    box().dispatchEvent(new Event("scroll"))
  }

  // jsdom has no ResizeObserver. This one lets a test say the box was resized.
  let resized: () => void = () => {}
  class SizeWatch {
    constructor(cb: () => void) {
      resized = cb
    }
    observe() {}
    disconnect() {}
  }

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal("ResizeObserver", SizeWatch)
    useTranscriptStore.setState({ segments: [], currentPartial: "", isTranscribing: false })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    // A box 200 tall holding 1000 of words.
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1000 })
    Object.defineProperty(box(), "clientHeight", { configurable: true, value: 200 })
    await frame()
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it("follows new words at the end, and stops while the operator reads back", async () => {
    await say("one")
    await frame()
    expect(box().scrollTop).toBe(1000)

    scrollTo(300)
    await say("two")
    await frame()
    expect(box().scrollTop).toBe(300)

    // Back at the end, it follows again.
    scrollTo(800)
    await say("three")
    await frame()
    expect(box().scrollTop).toBe(1000)
  })

  it("keeps following when words land before a follow scroll's event", async () => {
    await say("one")
    await frame()
    expect(box().scrollTop).toBe(1000)
    // More words land before the follow scroll's event, so the event finds the
    // box 100 short of the end.
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1300 })
    box().dispatchEvent(new Event("scroll"))

    await say("two")
    await frame()
    expect(box().scrollTop).toBe(1300)
  })

  it("stays on the newest words when the piece is resized", async () => {
    await say("one")
    await frame()
    expect(box().scrollTop).toBe(1000)
    // A narrower piece rewraps the words onto more lines.
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1400 })
    resized()
    await frame()
    expect(box().scrollTop).toBe(1400)

    // Reading back, a resize leaves the box where the operator put it.
    scrollTo(300)
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1600 })
    resized()
    await frame()
    expect(box().scrollTop).toBe(300)
  })

  it("draws only the newest lines of a long sermon, and earlier ones as the operator reads back", async () => {
    const ROW = 20
    const lines = () => [...box().querySelectorAll("p:not([hidden])")].map((p) => p.textContent)
    // As tall as the lines in it.
    Object.defineProperty(box(), "scrollHeight", { get: () => lines().length * ROW })
    const said = Array.from({ length: 1000 }, (_, i) => segment(`line ${i}`))
    act(() => useTranscriptStore.setState({ segments: said }))
    await frame()
    expect([lines().length, lines()[0]]).toEqual([200, "line 800"])

    // A new line takes the oldest one's place.
    await say("line 1000")
    await frame()
    expect([lines().length, lines()[0]]).toEqual([200, "line 801"])

    // Reading back, none go away under the operator's eyes.
    act(() => scrollTo(1500))
    await say("line 1001")
    expect([lines().length, lines()[0]]).toEqual([201, "line 801"])

    // Near the top the ones before come in, and what is on screen stays put.
    const top = () => lines()[box().scrollTop / ROW]
    act(() => scrollTo(100))
    expect([lines().length, lines()[0], top()]).toEqual([401, "line 601", "line 806"])

    act(() => scrollTo(box().scrollHeight - 200))
    expect([lines().length, lines()[0]]).toEqual([200, "line 802"])
  })

  it("shows the words said after a clear while the operator was reading back", async () => {
    act(() =>
      useTranscriptStore.setState({
        segments: Array.from({ length: 500 }, (_, i) => segment(`line ${i}`)),
      }),
    )
    await frame()
    act(() => scrollTo(300))
    act(() => useTranscriptStore.getState().clearTranscript())
    await say("a new sermon")
    expect(box().textContent).toContain("a new sermon")
  })

  it("is where the operator left it when the piece comes back", async () => {
    scrollTo(300)
    const el = box()
    show(false)
    await say("said while away")
    show(true)
    await frame()
    expect(box()).toBe(el)
    expect(box().scrollTop).toBe(300)
  })

  // Off the desk the box has no height, so it comes back at the top, and the
  // browser says it scrolled there before the first frame can put it back.
  const awayAndBack = async () => {
    show(false)
    await say("said while away")
    show(true)
    scrollTo(0)
    await frame()
  }

  it("follows the newest words again after a desk without it", async () => {
    await say("one")
    await frame()
    await awayAndBack()
    expect(box().scrollTop).toBe(1000)

    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1300 })
    await say("two")
    await frame()
    expect(box().scrollTop).toBe(1300)
  })

  it("comes back to the lines being read after a desk without it", async () => {
    scrollTo(300)
    await awayAndBack()
    expect(box().scrollTop).toBe(300)
  })
})
