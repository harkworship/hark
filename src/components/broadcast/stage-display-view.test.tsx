// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  live: null as unknown,
  stage: null as unknown,
  feed: true,
  heard: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string) =>
    Promise.resolve(
      command === "get_live_output"
        ? state.live
        : command === "get_stage_data"
          ? state.stage
          : null,
    ),
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit: () => Promise.resolve(),
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    state.heard.set(event, handler)
    return Promise.resolve(() => {})
  },
}))
vi.mock("@/lib/ndi-status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ndi-status")>()),
  getNdiStatus: () => Promise.resolve({ active: state.feed, width: 1920, height: 1080, fps: 30 }),
}))
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    start() {}
    stop() {}
  },
}))

import { StageDisplayView } from "./stage-display-view"

/** Esther 8:9 in the King James, the longest verse in the Bible. */
const LONGEST =
  "Then were the king's scribes called at that time in the third month, that is, the month Sivan, on the three and twentieth day thereof; and it was written according to all that Mordecai commanded unto the Jews, and to the lieutenants, and the deputies and rulers of the provinces which are from India unto Ethiopia, an hundred twenty and seven provinces, unto every province according to the writing thereof, and unto every people after their language, and to the Jews according to their writing, and according to their language."

/** Where the line over "Next" is on the 1080-high picture. */
const NEXT = 830

interface Drawn {
  text: string
  size: number
  y: number
}
let drawn: Drawn[] = []
let root: Root
let page: HTMLElement

beforeEach(() => {
  drawn = []
  state.feed = true
  page = document.createElement("div")
  root = createRoot(page)
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  const ctx = {
    font: "",
    // About how wide this typeface runs.
    measureText: (text: string) => ({ width: text.length * sizeOf(ctx.font) * 0.52 }),
    fillText: (text: string, _x: number, y: number) =>
      drawn.push({ text, size: sizeOf(ctx.font), y }),
    fillRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never)
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const sizeOf = (font: string) => Number(/(\d+)px/.exec(font)?.[1])

/** The lines of the current item in the last picture drawn for the stream. */
async function lines(text: string, message = "") {
  state.live = { verse: { reference: "Esther 8:9", segments: [{ text }] }, theme: {} }
  state.stage = { next: { label: "Esther 8:10", text: "And he wrote" }, message }
  await act(async () => root.render(<StageDisplayView />))
  const last = drawn.slice(drawn.map((d) => d.text).lastIndexOf("ESTHER 8:9"))
  const next = last.findIndex((d) => d.text.startsWith("NEXT"))
  return last.slice(message ? 2 : 1, next)
}

const bottom = (all: Drawn[]) => Math.max(...all.map((d) => d.y + d.size))

it("sends the stream every word of the longest verse, clear of what comes next", async () => {
  const words = await lines(LONGEST)
  expect(words.map((d) => d.text).join(" ")).toBe(LONGEST)
  expect(bottom(words)).toBeLessThanOrEqual(NEXT)
})

it("still fits it all when a message to the stage takes some of the room", async () => {
  const words = await lines(LONGEST, "Five minutes left")
  expect(words.map((d) => d.text).join(" ")).toBe(LONGEST)
  expect(bottom(words)).toBeLessThanOrEqual(NEXT)
})

it("fits the verse on the stage again when a message comes up over it", async () => {
  await lines(LONGEST)
  drawn = []
  const data = { ...(state.stage as object), message: "Five minutes left" }
  await act(async () => state.heard.get("stage-data-changed")!({ payload: data }))
  const label = drawn.map((d) => d.text).lastIndexOf("ESTHER 8:9")
  const next = drawn.findIndex((d, i) => i > label && d.text.startsWith("NEXT"))
  const words = drawn.slice(label + 2, next)
  expect(words.map((d) => d.text).join(" ")).toBe(LONGEST)
  expect(bottom(words)).toBeLessThanOrEqual(NEXT)
})

it("keeps a short verse at full size", async () => {
  const words = await lines("Jesus wept.")
  expect(words).toMatchObject([{ text: "Jesus wept.", size: 88 }])
})

it("fits the words on the stage page again each time they change", async () => {
  // A box 1,000 wide and 400 high, in letters 80 high at most.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000)
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400)
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(1000)
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    const size = parseFloat((this as HTMLElement).style.fontSize)
    return Math.ceil(((this.textContent ?? "").length * size * 0.52) / 1000) * size
  })
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ fontSize: "80px" } as CSSStyleDeclaration)
  const sizeOnPage = (text: string) =>
    [...page.querySelectorAll("p")].find((p) => p.textContent === text)!.style.fontSize
  const show = (text: string) =>
    act(async () =>
      state.heard.get("live-output-changed")!({
        payload: { verse: { reference: "Esther 8:9", segments: [{ text }] }, theme: {} },
      }),
    )

  await lines("Jesus wept.")
  expect(sizeOnPage("Jesus wept.")).toBe("80px")
  await show(LONGEST)
  expect(parseFloat(sizeOnPage(LONGEST))).toBeLessThan(45)
  await show("Jesus wept.")
  expect(sizeOnPage("Jesus wept.")).toBe("80px")
})

it("keeps the words while they are cleared, and says on the page and in the stream that the room can't see them", async () => {
  await lines("Jesus wept.")
  expect(page.textContent).not.toMatch(/words cleared/i)

  drawn = []
  const payload = { ...(state.live as object), cleared: true }
  await act(async () => state.heard.get("live-output-changed")!({ payload }))
  expect(page.textContent).toContain("Room: words cleared")
  expect(page.textContent).toContain("Jesus wept.")
  expect(page.textContent).toContain("And he wrote")
  const stream = drawn.map((d) => d.text)
  expect(stream).toContain("ROOM: WORDS CLEARED")
  expect(stream).toContain("Jesus wept.")
})

describe("the line for what comes next", () => {
  const line = async (stage: object) => {
    state.live = null
    state.stage = { next: null, planOver: false, message: "", shown: true, ...stage }
    await act(async () => root.render(<StageDisplayView />))
    return [page.textContent, drawn.map((d) => d.text).join(" ")]
  }

  it("says the plan is over on the page and in the stream when it is", async () => {
    const [screen, stream] = await line({ planOver: true })
    expect(screen).toContain("End of plan")
    expect(stream).toContain("END OF PLAN")
  })

  it("is left out of both when nobody knows what comes next", async () => {
    const [screen, stream] = await line({})
    expect(screen).not.toMatch(/end of plan|next/i)
    expect(stream).not.toMatch(/end of plan|next/i)
  })
})

describe("the clock", () => {
  const TEN = new Date(2026, 11, 20, 10, 0, 0)
  const clock = (at: number) =>
    new Date(TEN.getTime() + at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
  const open = async (shown: boolean) => {
    vi.useFakeTimers({ now: TEN })
    state.live = null
    state.stage = { next: null, message: "", shown }
    await act(async () => root.render(<StageDisplayView />))
    await act(async () => vi.advanceTimersByTime(60_000))
  }

  it("goes on while the stage is shown", async () => {
    await open(true)
    expect(page.textContent).toContain(clock(60_000))
  })

  it("rests while the stage is hidden, and is right as soon as it shows", async () => {
    state.feed = false
    await open(false)
    expect(page.textContent).toContain(clock(0))
    expect(drawn).toEqual([])

    const shown = { next: null, message: "", shown: true }
    await act(async () => state.heard.get("stage-data-changed")?.({ payload: shown }))
    expect(page.textContent).toContain(clock(60_000))
  })

  it("still goes out on NDI every second while the stage is hidden", async () => {
    await open(false)
    expect(drawn.map((d) => d.text)).toContain(clock(59_000))
    expect(drawn.map((d) => d.text)).toContain(clock(60_000))
  })
})
