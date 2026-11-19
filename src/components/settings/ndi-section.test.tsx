// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { applyNdiOutput } from "@/lib/ndi-lifecycle"
import { NDI_FEED_OFF, useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { NdiSection } from "./ndi-section"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useNdiFeeds.setState({ audience: NDI_FEED_OFF, stage: NDI_FEED_OFF })
  useNdiStore.getState().setOutput("audience", { enabled: false })
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
  invoke.mockReset()
})

it("keeps a feed's settings locked in Screens while a feed whose stop failed is still on", async () => {
  let feedRunning = false
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") {
      feedRunning = true
      return Promise.resolve()
    }
    if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    if (cmd === "get_ndi_status") return Promise.resolve(feedRunning ? { active: true } : null)
    return Promise.resolve()
  })
  act(() => root.render(<NdiSection />))
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!

  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  await act(() => applyNdiOutput("audience"))
  expect(sourceName().disabled).toBe(true)

  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  await act(() => applyNdiOutput("audience"))
  expect(useNdiFeeds.getState().audience.on).toBe(true)
  expect(sourceName().disabled).toBe(true)
})

it("keeps Screens and Video locked after On then Off until the stop replies", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  let finishStart: () => void = () => {}
  let finishStop: () => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "start_ndi") return new Promise<void>((r) => (finishStart = r))
    if (cmd === "stop_ndi") return new Promise<void>((r) => (finishStop = r))
    return Promise.resolve()
  })
  act(() =>
    root.render(
      <>
        <NdiSection />
        <VideoSection />
      </>,
    ),
  )
  const sourceName = () => document.querySelector<HTMLInputElement>("input")!
  const size = () => document.getElementById("feed-size") as HTMLButtonElement
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))

  // On, then Off before the start replies.
  act(() => useNdiStore.getState().setOutput("audience", { enabled: true }))
  const on = applyNdiOutput("audience")
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  const off = applyNdiOutput("audience")

  await settle()
  expect(invoke).toHaveBeenCalledWith("start_ndi", expect.anything())

  // The start succeeds. The feed runs until the stop replies.
  finishStart()
  await settle()
  expect(sourceName().disabled).toBe(true)
  expect(size().disabled).toBe(true)
  // The stop has not failed, so there is nothing to try again yet.
  expect(document.body.textContent).not.toContain("Try stopping again")
  expect(document.body.textContent).toContain("It is stopping now.")
  expect(document.body.textContent).not.toContain("turn the feed off in Screens")

  expect(invoke).toHaveBeenLastCalledWith("stop_ndi", expect.anything())
  finishStop()
  await act(() => Promise.all([on, off]))
  expect(sourceName().disabled).toBe(false)
  expect(size().disabled).toBe(false)
})
