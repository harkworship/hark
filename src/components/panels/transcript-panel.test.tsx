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

import { useTranscriptStore } from "@/stores/transcript-store"
import type { TranscriptSegment } from "@/types"
import { TranscriptPanel } from "./transcript-panel"

function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label)
}

describe("transcript panel footer", () => {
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
    await act(async () => button("Start transcribing")!.click())
    expect(useTranscriptStore.getState().connectionStatus).toBe("connecting")
    expect(button("Start transcribing")).toBeUndefined()

    mockInvoke.mockResolvedValueOnce(undefined)
    await act(async () => button("Stop transcribing")!.click())

    expect(mockInvoke).toHaveBeenLastCalledWith("stop_transcription", {
      session: expect.any(Number),
    })
    expect(useTranscriptStore.getState().connectionStatus).toBe("disconnected")
    expect(button("Start transcribing")).toBeDefined()
  })

  it("keeps Stop while a start that already connected waits for its reply", async () => {
    await act(async () => button("Start transcribing")!.click())
    // stt_connected for this session lands before start_transcription replies.
    act(() => useTranscriptStore.getState().setConnectionStatus("connected"))

    expect(button("Start transcribing")).toBeUndefined()
    expect(button("Stop transcribing")).toBeDefined()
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

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    useTranscriptStore.setState({ segments: [], currentPartial: "", isTranscribing: false })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    // A box 200 tall holding 1000 of words.
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1000 })
    Object.defineProperty(box(), "clientHeight", { configurable: true, value: 200 })
    await frame()
  })

  afterEach(() => act(() => root.unmount()))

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
})

describe("transcript lines", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    useTranscriptStore.setState({ segments: [], currentPartial: "", isTranscribing: false })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<TranscriptPanel />))
  })

  afterEach(() => act(() => root.unmount()))

  it("sets references in Glacier and steps older lines back", async () => {
    await act(async () => {
      useTranscriptStore.getState().addSegment(segment("He tells him in John 3:16, for God."))
      useTranscriptStore.getState().addSegment(segment("Then 1 Corinthians 13:4-7 and love."))
    })
    const lines = [...document.querySelectorAll('[data-slot="transcript-panel"] p')]
    expect(lines[0].className).toContain("text-text-2")
    expect(lines[1].classList.contains("text-text")).toBe(true)
    const refs = [...document.querySelectorAll('[data-slot="reference"]')]
    expect(refs.map((r) => r.textContent)).toEqual(["John 3:16", "1 Corinthians 13:4-7"])
    expect(refs[0].className).toContain("text-hear")
    // The words around a reference stay in the line.
    expect(lines[0].textContent).toBe("He tells him in John 3:16, for God.")
  })

  it("titles the piece Transcript and keeps Sermon in its menu", () => {
    const title = document.querySelector('[data-slot="panel-header"]')!.textContent
    expect(title).toContain("Transcript")
    expect(title).not.toMatch(/live/i)
    expect(button("Sermon")).toBeUndefined()
    expect(document.querySelector('button[aria-label="Transcript options"]')).not.toBeNull()
  })
})
