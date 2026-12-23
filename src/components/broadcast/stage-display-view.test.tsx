// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ live: null as unknown, stage: null as unknown }))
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
  listen: () => Promise.resolve(() => {}),
}))
vi.mock("@/lib/ndi-status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ndi-status")>()),
  getNdiStatus: () => Promise.resolve({ active: true, width: 1920, height: 1080, fps: 30 }),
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

beforeEach(() => {
  drawn = []
  root = createRoot(document.createElement("div"))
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
    stroke: () => {},
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never)
})
afterEach(() => {
  act(() => root.unmount())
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

it("keeps a short verse at full size", async () => {
  const words = await lines("Jesus wept.")
  expect(words).toMatchObject([{ text: "Jesus wept.", size: 88 }])
})
