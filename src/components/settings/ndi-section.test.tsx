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
