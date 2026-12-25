// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, beforeEach, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

let applyNdiOutput: typeof import("@/lib/ndi-lifecycle").applyNdiOutput
let readNdiFeeds: typeof import("@/lib/ndi-lifecycle").readNdiFeeds
let useNdiStore: typeof import("@/stores/ndi-store").useNdiStore
let VideoSection: typeof import("./video-section").VideoSection

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

// Loaded again for each test, as after a webview reload: the NDI lifecycle
// remembers what was asked of each feed.
beforeEach(async () => {
  vi.resetModules()
  ;({ applyNdiOutput, readNdiFeeds } = await import("@/lib/ndi-lifecycle"))
  ;({ useNdiStore } = await import("@/stores/ndi-store"))
  ;({ VideoSection } = await import("./video-section"))
})

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const status = () => document.querySelector('[role="status"]')?.textContent

it("keeps focus on Stop feed when its stop fails and the read-back finds the feed still on", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  let statusFails = true
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "get_ndi_status")
      return statusFails ? Promise.reject("NDI runtime busy") : Promise.resolve({ active: true })
    if (cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    return Promise.resolve()
  })
  const root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() => root.render(<VideoSection />))
  await act(() => readNdiFeeds())
  expect(status()).toBe("Video feed may still be on")

  // Stop feed fails, and the read after it finds the feed still sending.
  statusFails = false
  const stop = button("Stop feed")!
  stop.focus()
  await act(async () => {
    stop.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(status()).toBe("Video feed is on")
  // The pressed button stays in place as the retry, and keeps focus.
  expect(stop.isConnected).toBe(true)
  expect(stop.textContent).toBe("Try stopping again")
  expect(document.activeElement).toBe(stop)
  act(() => root.unmount())
})

it("moves focus to the stop button when Read again finds the feed still on with its switch off", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  let fails = true
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "get_ndi_status")
      return fails ? Promise.reject("NDI runtime busy") : Promise.resolve({ active: true })
    if (cmd === "start_ndi" || cmd === "stop_ndi") return Promise.reject("NDI runtime busy")
    return Promise.resolve()
  })
  const root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() => root.render(<VideoSection />))
  // Switching the feed on and then off in Screens fails, and so does each read
  // after them, so Hark can't tell whether the feed runs.
  await act(() => {
    useNdiStore.getState().setOutput("audience", { enabled: true })
    return applyNdiOutput("audience")
  })
  await act(() => {
    useNdiStore.getState().setOutput("audience", { enabled: false })
    return applyNdiOutput("audience")
  })
  expect(status()).toBe("Video feed may still be on")

  // Read again by keyboard. The read goes through and finds the feed sending.
  fails = false
  const read = button("Read again")!
  read.focus()
  await act(async () => {
    read.click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(status()).toBe("Video feed is on")
  // Read again is gone, so focus moves to the stop that stays in the row.
  expect(read.isConnected).toBe(false)
  expect(document.activeElement).toBe(button("Try stopping again"))
  act(() => root.unmount())
})
