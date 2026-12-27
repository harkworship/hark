// @vitest-environment jsdom
/** What a button low in Settings opens has to be in sight, not under the fold. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { micTest } from "@/engine/mic"
import { useSettingsDialogStore, type SettingsSection } from "@/lib/settings-dialog"
import { useTranscriptStore } from "@/stores/transcript-store"
import { loadSettingsSections } from "@/test/settings-sections"
import { SettingsDialog } from "./settings-dialog"

/** The section's height at 1280x800, and where what opens starts in it. */
const VIEW = 552
const OPENS_AT = 560
/** How tall what opened is now. */
let tall = 48

const sized = new Set<() => void>()
class FakeResizeObserver {
  private cb: () => void
  constructor(cb: () => void) {
    this.cb = cb
  }
  observe() {
    sized.add(this.cb)
    this.cb()
  }
  unobserve() {}
  disconnect() {
    sized.delete(this.cb)
  }
}

let root: Root
let host: HTMLElement

const page = () => document.querySelector<HTMLElement>("section[aria-labelledby]")!
const inSight = () => OPENS_AT + tall <= page().scrollTop + VIEW
const press = (name: string) =>
  act(async () => {
    const all = [...document.querySelectorAll<HTMLElement>("[role=dialog] button")]
    all.find((b) => b.textContent!.trim() === name)!.click()
  })
const open = (section: SettingsSection) =>
  act(async () => useSettingsDialogStore.getState().openSettings(section))
/** What opened now fills this much, as its words wrap onto more lines. */
const grow = (to: number) =>
  act(() => {
    tall = to
    sized.forEach((cb) => cb())
  })

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("ResizeObserver", FakeResizeObserver)
  tall = 48
  Element.prototype.scrollIntoView = () => {
    page().scrollTop = Math.max(page().scrollTop, OPENS_AT + tall - VIEW)
  }
  useTranscriptStore.setState({ segments: [], currentPartial: "", isTranscribing: false })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<SettingsDialog />))
  await loadSettingsSections()
})

afterEach(async () => {
  await act(() => micTest.stop())
  act(() => useSettingsDialogStore.getState().closeSettings())
  act(() => root.unmount())
  host.remove()
  act(() => island.reset())
  Reflect.deleteProperty(Element.prototype, "scrollIntoView")
  sized.clear()
  vi.unstubAllGlobals()
})

describe("Test mic in Settings", () => {
  it("shows the words Hark hears as the test opens, and as they fill more lines", async () => {
    await open("audio")
    await press("Test mic")
    expect(page().textContent).toContain("Listening. Say a sentence.")
    expect(inSight()).toBe(true)

    grow(148)
    expect(inSight()).toBe(true)
  })

  it("leaves the page where the operator scrolled it, until they come back down", async () => {
    await open("audio")
    await press("Test mic")
    const end = page().scrollTop
    page().scrollTop = 0
    grow(68)
    expect(page().scrollTop).toBe(0)

    page().scrollTop = end
    grow(88)
    expect(inSight()).toBe(true)
  })
})

describe("Help in Settings", () => {
  it.each(["Read the licence", "Read the terms"])("shows what %s opened", async (name) => {
    tall = 224
    await open("help")
    await press(name)
    expect(document.querySelector("[role=dialog] pre")).not.toBeNull()
    expect(inSight()).toBe(true)
  })
})
