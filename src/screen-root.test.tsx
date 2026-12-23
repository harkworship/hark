// @vitest-environment jsdom
import { act, useSyncExternalStore } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const events = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  emit: events.emit,
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    events.handlers.set(event, handler)
    return Promise.resolve(() => {
      if (events.handlers.get(event) === handler) events.handlers.delete(event)
    })
  },
}))
vi.mock("@/lib/media-root", () => ({ initMediaRoot: () => Promise.resolve() }))
vi.mock("@/lib/deck-fonts", () => ({ initDeckFonts: () => {} }))

import { invoke } from "@tauri-apps/api/core"
import { mountScreen } from "./screen-root"

/** What the screen is showing. "bad" is something it can't draw. */
let content = ""
const redraws = new Set<() => void>()
const show = (next: string) =>
  act(async () => {
    content = next
    redraws.forEach((redraw) => redraw())
    events.handlers.get("live-output-changed")?.({ payload: null })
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
  return <p>{now}</p>
}

let unmount: () => void
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.spyOn(console, "error").mockImplementation(() => {})
  document.body.innerHTML = '<div id="root"></div>'
  content = "John 3:16"
  await act(async () => (unmount = mountScreen("live", <View />)))
})
afterEach(() => {
  act(() => unmount())
  events.emit.mockClear()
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

it("stays black and says so again when the next thing can't be drawn either", async () => {
  await show("bad")
  await show("bad")
  expect(document.body.textContent).toBe("")
  expect(events.emit).toHaveBeenCalledTimes(2)
})
