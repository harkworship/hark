// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { readNdiFeeds } from "@/lib/ndi-lifecycle"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const status = () => document.querySelector('[role="status"]')?.textContent

// Module state in the NDI lifecycle starts fresh in this file, as it does
// after a webview reload.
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
