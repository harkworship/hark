// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { calls } = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    calls.push(cmd)
    return Promise.resolve([])
  }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startMicWatch } from "@/engine/mic"
import { setup, useSetup } from "@/lib/first-launch"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { tour, useTour } from "@/lib/tour"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { HelpSection } from "./help-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let top: HTMLElement
let stopMic: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  calls.length = 0
  setup.reset()
  useSettingsDialogStore.setState({ isOpen: true, activeSection: "help" })
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  // The tour's first step points at the top bar.
  top = document.body.appendChild(document.createElement("header"))
  top.dataset.slot = "top-bar"
  top.getClientRects = () => [{}] as unknown as DOMRectList
  stopMic = startMicWatch()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => tour.end())
  act(() => root.unmount())
  stopMic()
  host.remove()
  top.remove()
})

describe("Start tour in Settings Help", () => {
  it("closes setup's mic check, so capture stops under the tour", async () => {
    // Setup's mic list is open behind Settings, so the mic check is capturing.
    act(() => setup.chooseMic())
    expect(calls).toContain("start_mic_check")
    calls.length = 0

    act(() => root.render(<HelpSection />))
    const start = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Start tour"),
    )!
    await act(async () => {
      start.click()
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })

    expect(useTour.getState().steps).not.toBeNull()
    expect(useSetup.getState().choosingMic).toBe(false)
    expect(calls).toContain("stop_mic_check")
  })
})
