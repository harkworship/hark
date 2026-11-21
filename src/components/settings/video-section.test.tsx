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

import { applyNdiOutput, readNdiFeeds } from "@/lib/ndi-lifecycle"
import { NDI_FEED_OFF, useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  useNdiFeeds.setState({ audience: NDI_FEED_OFF, stage: NDI_FEED_OFF })
  root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() => root.render(<VideoSection />))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
  invoke.mockReset()
})

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const status = () => document.querySelector('[role="status"]')?.textContent
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

// The first test needs the NDI lifecycle fresh, as after a webview reload.
it("offers the stop again when a read after a stop that replied finds the feed still on", async () => {
  let statusFails = true
  let finishStop: () => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "get_ndi_status") {
      return statusFails ? Promise.reject("NDI runtime busy") : Promise.resolve({ active: true })
    }
    if (cmd === "stop_ndi") return new Promise<void>((r) => (finishStop = r))
    return Promise.resolve()
  })
  await act(() => readNdiFeeds())
  expect(status()).toBe("Video feed may still be on")

  // Screens stops the feed, and Read again waits behind that stop.
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  const stopping = applyNdiOutput("audience")
  statusFails = false
  await act(async () => {
    button("Read again")!.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  // The stop replies, but the read after it finds the feed still sending.
  finishStop()
  await act(() => stopping)
  await settle()

  expect(useNdiFeeds.getState().audience).toEqual({
    on: true,
    unknown: false,
    error: null,
    busy: false,
  })
  expect(status()).toBe("Video feed is on")
  expect(document.body.textContent).toContain("The feed is still running, so stop it again.")
  expect(button("Try stopping again")).toBeDefined()
})

it("leaves focus where the operator moved it when a stop retry settles", async () => {
  let stopFails = true
  let sending = true
  let finishStop: () => void = () => {}
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "get_ndi_status") return Promise.resolve({ active: sending })
    if (cmd === "stop_ndi") {
      if (stopFails) return Promise.reject("NDI runtime busy")
      return new Promise<void>((r) => {
        finishStop = () => {
          sending = false
          r()
        }
      })
    }
    return Promise.resolve()
  })
  // A stop fails and the read-back says the feed still runs.
  act(() => useNdiStore.getState().setOutput("audience", { enabled: false }))
  await act(() => applyNdiOutput("audience"))
  const retry = button("Try stopping again")!
  expect(retry).toBeDefined()

  stopFails = false
  retry.focus()
  await act(async () => {
    retry.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  // While the stop is out, the operator moves on to another part of Settings.
  const elsewhere = document.body.appendChild(document.createElement("button"))
  elsewhere.textContent = "Speech"
  elsewhere.focus()

  finishStop()
  await settle()
  expect(status()).toBe("Video feed is off")
  expect(document.activeElement).toBe(elsewhere)
})
