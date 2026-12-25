// @vitest-environment jsdom
import { act, useSyncExternalStore } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

type Handler = (e: { payload: unknown }) => void
const events = vi.hoisted(() => ({
  handlers: [] as { event: string; handler: unknown }[],
  emit: vi.fn(() => Promise.resolve()),
  deaf: false,
  slow: false,
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  emit: events.emit,
  listen: (event: string, handler: unknown) => {
    if (events.deaf) return Promise.reject("no event bus")
    if (events.slow) return new Promise(() => {})
    const entry = { event, handler }
    events.handlers.push(entry)
    return Promise.resolve(() => events.handlers.splice(events.handlers.indexOf(entry), 1))
  },
}))
const capture = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    running = false
    start = capture.start
    stop = capture.stop
  },
}))
vi.mock("@/lib/media-root", () => ({ initMediaRoot: () => Promise.resolve() }))
vi.mock("@/lib/deck-fonts", () => ({ initDeckFonts: vi.fn() }))

import { invoke } from "@tauri-apps/api/core"
import { initDeckFonts } from "@/lib/deck-fonts"
import { ASK_MS } from "@/lib/screens"
import { mountScreen } from "./screen-root"

/** What the screen is showing. "bad" is something it can't draw. */
let content = ""
const redraws = new Set<() => void>()
const show = (next: string) =>
  act(async () => {
    content = next
    redraws.forEach((redraw) => redraw())
    for (const { event, handler } of [...events.handlers])
      if (event === "live-output-changed") (handler as Handler)({ payload: next })
  })

function View() {
  const now = useSyncExternalStore(
    (redraw) => {
      redraws.add(redraw)
      return () => redraws.delete(redraw)
    },
    () => content,
  )
  if (now === "bad") throw new Error("can't draw this")
  if (now === "clip") return <video src="asset://localhost/gone.mp4" />
  if (now === "picture") return <img src="asset://localhost/gone.png" alt="" />
  return <p>{now}</p>
}

let unmount: () => void
const start = () => act(async () => (unmount = mountScreen("live", <View />)))
let feed: unknown = null
beforeEach(async () => {
  feed = null
  events.deaf = false
  events.slow = false
  vi.mocked(invoke).mockImplementation((command) =>
    Promise.resolve(command === "get_ndi_status" ? feed : content),
  )
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.spyOn(console, "error").mockImplementation(() => {})
  document.body.innerHTML = '<div id="root"></div>'
  content = "John 3:16"
  await start()
})
afterEach(() => {
  act(() => unmount())
  events.emit.mockClear()
  capture.start.mockClear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("goes black when it can't draw, tells the operator, and draws the next thing shown", async () => {
  expect(document.body.textContent).toBe("John 3:16")

  await show("bad")
  expect(document.body.textContent).toBe("")
  expect(document.querySelector("#root > *")!.className).toContain("bg-black")
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "content" }]])

  await show("John 3:17")
  expect(document.body.textContent).toBe("John 3:17")
  expect(events.emit).toHaveBeenCalledTimes(1)
})

it("still hides on Esc when it can't draw, as it may cover the operator's only screen", async () => {
  await show("bad")
  vi.mocked(invoke).mockClear()
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
  expect(invoke).toHaveBeenCalledWith("hide_live_output")
})

it("takes Esc for itself, so on Linux the next Esc isn't lost", () => {
  const esc = new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
  window.dispatchEvent(esc)
  expect(esc.defaultPrevented).toBe(true)
  const other = new KeyboardEvent("keydown", { key: "F5", cancelable: true })
  window.dispatchEvent(other)
  expect(other.defaultPrevented).toBe(false)
})

it("tells the operator when Esc couldn't hide it", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("no window")
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "hide" }]])
})

it("stays black and says so again when the next thing can't be drawn either", async () => {
  await show("bad")
  await show("bad")
  expect(document.body.textContent).toBe("")
  expect(events.emit).toHaveBeenCalledTimes(2)
})

it("draws the next thing shown even when it comes before anything new could listen", async () => {
  events.slow = true
  await show("bad")
  await show("John 3:17")
  expect(document.body.textContent).toBe("John 3:17")
})

it("comes back in a window that can't listen too", async () => {
  act(() => unmount())
  vi.useFakeTimers()
  events.deaf = true
  document.body.innerHTML = '<div id="root"></div>'
  await start()
  await show("bad")
  expect(document.body.textContent).toBe("")
  await show("John 3:17")
  await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
  expect(document.body.textContent).toBe("John 3:17")
})

it("tells the operator when a clip on the screen won't load or play", async () => {
  await show("clip")
  expect(events.emit).not.toHaveBeenCalled()

  document.querySelector("video")!.dispatchEvent(new Event("error"))
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "media" }]])

  // An error in a script comes to the window itself, and is not about a file.
  events.emit.mockClear()
  window.dispatchEvent(new Event("error"))
  expect(events.emit).not.toHaveBeenCalled()
})

it("shows the room nothing in place of a picture that won't load, until one does", async () => {
  await show("picture")
  const picture = document.querySelector("img")!
  picture.dispatchEvent(new Event("error"))
  expect(picture.style.visibility).toBe("hidden")
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "media" }]])

  picture.dispatchEvent(new Event("load"))
  expect(picture.style.visibility).toBe("")
})

it("leaves a deck font that won't load for the main window to report", () => {
  expect(vi.mocked(initDeckFonts).mock.lastCall).toEqual([])
})

it("sends the stream a clear picture while it can't draw, not the last slide", async () => {
  feed = { active: true, width: 1920, height: 1080, fps: 30, seeThrough: false }
  await show("bad")
  const [source, options] = capture.start.mock.calls[0]
  expect(source()).toBe(document.querySelector("canvas"))
  expect(options).toMatchObject({ outputId: "hark-audience", width: 1920 })
})
