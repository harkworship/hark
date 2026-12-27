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

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { startMicWatch } from "@/engine/mic"
import { setup, useSetup } from "@/engine/first-launch"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { tour, useTour } from "@/engine/tour"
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
  island.reset()
  stopMic()
  host.remove()
  top.remove()
})

describe("Start tour in Settings Help", () => {
  it("closes setup's mic check, so capture stops under the tour", async () => {
    // Setup's mic list is open behind Settings, so the mic check is capturing.
    act(() => setup.goto("mic"))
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

  it("never Takes on the next Enter or Space after the tour ends on its own, started by keyboard", async () => {
    const settings = top.appendChild(document.createElement("button"))
    settings.dataset.tour = "settings"
    settings.dataset.settingsGear = ""
    settings.textContent = "Settings"
    const cued = { reference: "John 3:16", segments: [] }
    useBroadcastStore.setState({ preview: cued })
    const stopKeys = startKeymap()
    try {
      act(() => root.render(<HelpSection />))
      const start = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Start tour"),
      )!
      // A button pressed with Enter or Space clicks with detail 0.
      await act(async () => {
        start.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }))
        await new Promise((r) => requestAnimationFrame(() => r(null)))
      })
      expect(useTour.getState().steps).not.toBeNull()

      // The mic drops mid-tour, so the island warns and the tour ends.
      act(() =>
        island.setProblem({
          label: "Mic disconnected",
          title: "Mic lost",
          detail: "Check the cable.",
        }),
      )
      expect(useTour.getState().steps).toBeNull()
      expect(document.activeElement).toBe(settings)
      for (const init of [{ key: "Enter" }, { key: " ", code: "Space" }]) {
        act(() => {
          settings.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }))
        })
      }
      expect(useBroadcastStore.getState().program).toBeNull()
    } finally {
      stopKeys()
      settings.remove()
    }
  })
})

describe("NDI notice in Settings Help", () => {
  it("names NDI's trademark owner, opens ndi.video and shows the end-user terms", () => {
    act(() => root.render(<HelpSection />))
    expect(host.textContent).toContain("NDI® is a registered trademark of Vizrt NDI AB.")

    const site = [...host.querySelectorAll("button")].find((b) => b.textContent === "ndi.video")!
    act(() => site.click())
    expect(calls).toContain("open_ndi_site")

    const read = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Read the terms",
    )!
    act(() => read.click())
    expect(host.querySelector("pre")?.textContent).toContain("Vizrt NDI AB. All rights reserved.")
    expect(host.querySelector("pre")?.textContent).toContain("Don't reverse engineer")
  })
})
