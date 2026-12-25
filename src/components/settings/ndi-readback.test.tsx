// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeAll, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(() => Promise.resolve([])),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
  currentMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { readNdiFeeds } from "@/lib/ndi-lifecycle"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { BroadcastSettings } from "@/components/broadcast/broadcast-settings"
import { VideoSection } from "./video-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

// Module state in the NDI lifecycle starts fresh in this file, as it does
// after a webview reload.
it("shows a feed the backend kept through a reload as on, locked until read, and stops it from Screens", async () => {
  const status = { active: true, width: 1280, height: 720, fps: 30 }
  // Status reads wait until the test lets them through.
  const held: (() => void)[] = []
  let hold = true
  let sending = true
  invoke.mockImplementation((cmd: string, args?: { outputId: string }) => {
    if (cmd === "get_ndi_status") {
      const reply = () => (sending && args?.outputId === "hark-audience" ? status : null)
      return hold ? new Promise((r) => held.push(() => r(reply()))) : Promise.resolve(reply())
    }
    if (cmd === "stop_ndi") sending = false
    return Promise.resolve()
  })
  const root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() =>
    root.render(
      <>
        <BroadcastSettings open onOpenChange={() => {}} tab="ndi" />
        <VideoSection />
      </>,
    ),
  )
  const size = () => document.getElementById("feed-size") as HTMLButtonElement
  const audienceSwitch = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!

  // Settings stay locked while the backend is asked.
  const read = readNdiFeeds()
  await act(() => new Promise((r) => setTimeout(r, 0)))
  expect(size().disabled).toBe(true)

  hold = false
  held.splice(0).forEach((reply) => reply())
  await act(() => read)

  expect(useNdiFeeds.getState().audience).toEqual({
    on: true,
    unknown: false,
    error: null,
    busy: false,
  })
  expect(useNdiFeeds.getState().stage).toEqual({
    on: false,
    unknown: false,
    error: null,
    busy: false,
  })
  expect(useNdiStore.getState().stage.enabled).toBe(false)
  expect(document.body.textContent).toContain("Video feed is on")
  expect(size().disabled).toBe(true)
  expect(audienceSwitch().getAttribute("aria-checked")).toBe("true")

  // Turning its switch off in Screens stops it.
  await act(async () => {
    audienceSwitch().click()
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(invoke).toHaveBeenCalledWith("stop_ndi", { outputId: "hark-audience" })
  expect(document.body.textContent).toContain("Video feed is off")
  expect(size().disabled).toBe(false)
  act(() => root.unmount())
})
