// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { start } = vi.hoisted(() => ({ start: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@/engine/transcription", () => ({ transcription: { start } }))

import { setup, setupShowing, tourOffer } from "@/lib/first-launch"
import { tour, useTour } from "@/lib/tour"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { VerseRenderData } from "@/types"
import { FirstLaunch } from "./first-launch"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  setup.reset()
  start.mockClear()
  useSettingsStore.setState({
    setupDone: false,
    tourOffered: false,
    deepgramApiKey: null,
    audioDeviceId: null,
    sttProvider: "whisper",
  })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<FirstLaunch />))
})

afterEach(() => {
  act(() => tour.end())
  act(() => root.unmount())
  host.remove()
})

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const setupCard = () => host.querySelector('[data-slot="first-launch"]')
const offerCard = () => host.querySelector('[data-slot="tour-offer"]')

describe("first launch setup", () => {
  it("shows on a fresh install with step 3 locked", () => {
    expect(setupShowing()).toBe(true)
    expect(setupCard()?.textContent).toContain("Get Hark ready")
    expect(setupCard()?.textContent).toContain("Choose your microphone")
    expect(setupCard()?.textContent).toContain("Connect speech recognition")
    expect(button("Start listening")!.disabled).toBe(true)
    expect(host.querySelector('[aria-label="Locked"]')).not.toBeNull()
    expect(host.textContent).toContain("Complete steps 1 and 2 to unlock.")
  })

  it("doesn't show once setup is done", () => {
    act(() => useSettingsStore.setState({ setupDone: true }))
    expect(setupCard()).toBeNull()
    expect(offerCard()).toBeNull()
  })

  it("puts itself away for now with Hide for now", () => {
    act(() => button("Hide for now")!.click())
    expect(setupCard()).toBeNull()
    expect(setupShowing()).toBe(false)
    // Only for now: setup still isn't done, so it shows when Hark next starts.
    expect(useSettingsStore.getState().setupDone).toBe(false)
  })

  it("opens the mic list and level bar, then marks step 1 done", () => {
    act(() => button("Choose microphone")!.click())
    expect(host.querySelector('[aria-label="Microphone"]')).not.toBeNull()
    expect(host.querySelector('[role="meter"]')).not.toBeNull()
    act(() => button("Use this mic")!.click())
    expect(host.textContent).toContain("System default")
    expect(button("Change")).toBeDefined()
    expect(host.querySelectorAll('[aria-label="Done"]')).toHaveLength(1)
  })

  it("unlocks step 3 with a saved key and finishes for good", () => {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    expect(button("Start listening")!.disabled).toBe(true)
    // KeyField saves a key only once it passes its check.
    act(() => useSettingsStore.setState({ deepgramApiKey: "dg-key" }))
    expect(button("Start listening")!.disabled).toBe(false)

    act(() => button("Start listening")!.click())
    const s = useSettingsStore.getState()
    expect(s.setupDone).toBe(true)
    expect(s.sttProvider).toBe("deepgram")
    expect(start).toHaveBeenCalledOnce()
    expect(setupCard()).toBeNull()
  })

  it("can use speech on this computer instead of a key", () => {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Use speech on this computer")!.click())
    expect(host.textContent).toContain("No key needed")
    act(() => button("Start listening")!.click())
    expect(useSettingsStore.getState().sttProvider).toBe("whisper")
    expect(useSettingsStore.getState().setupDone).toBe(true)
  })
})

describe("the tour offer after setup", () => {
  function finish() {
    act(() => button("Choose microphone")!.click())
    act(() => button("Use this mic")!.click())
    act(() => button("No key? Use speech on this computer")!.click())
    act(() => button("Start listening")!.click())
  }

  it("is offered once, right after setup", () => {
    expect(tourOffer(true, false, false)).toBe(false)
    expect(tourOffer(true, true, true)).toBe(false)
    expect(tourOffer(true, false, true)).toBe(true)

    finish()
    expect(offerCard()?.textContent).toContain("Hark is set up")
    act(() => button("Not now")!.click())
    expect(useSettingsStore.getState().tourOffered).toBe(true)
    expect(offerCard()).toBeNull()
  })

  it("waits while something is on air and isn't used up by it", () => {
    finish()
    const verse: VerseRenderData = { reference: "John 3:16", segments: [] }
    act(() => useBroadcastStore.setState({ program: verse }))
    expect(offerCard()?.textContent).toContain("The tour can start once nothing is on air.")
    expect(button("Take the tour")!.disabled).toBe(true)
    expect(useSettingsStore.getState().tourOffered).toBe(false)
  })

  it("starts the tour and counts as the offer", () => {
    const top = document.body.appendChild(document.createElement("header"))
    top.dataset.slot = "top-bar"
    top.getClientRects = () => [{}] as unknown as DOMRectList
    finish()
    act(() => button("Take the tour")!.click())
    expect(useTour.getState().steps).not.toBeNull()
    expect(useSettingsStore.getState().tourOffered).toBe(true)
    // The offer steps aside while the tour runs.
    expect(offerCard()).toBeNull()
    top.remove()
  })
})
