// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { mountEnv } from "@/components/panels/builder/test-helpers"
import { useAudioStore } from "@/stores/audio-store"
import { useBrandStore } from "@/stores/brand-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import { SoundSection } from "./sound-section"

const settings = () => useSettingsStore.getState()
const byLabel = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[aria-label]")].find(
    (el) => el.getAttribute("aria-label") === name,
  )
const button = (name: string) =>
  byLabel(name) ?? [...document.querySelectorAll("button")].find((b) => b.textContent === name)
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
/** Radix tabs change on the press, not the click. */
const tab = (name: string) =>
  act(async () => {
    const el = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name)!
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
  })

describe("Settings > Sound background", () => {
  let root: Root
  beforeEach(async () => {
    mountEnv()
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    useSettingsStore.setState(useSettingsStore.getInitialState())
    useSoundBackground.setState(useSoundBackground.getInitialState())
    useBrandStore.setState({ colours: [] })
    useAudioStore.setState({ devices: [], listed: false })
    document.body.innerHTML = ""
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SoundSection />))
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
  })

  it("is one switch until it is turned on", async () => {
    expect(document.querySelectorAll("button")).toHaveLength(1)
    await click(document.querySelector("#sound-background"))
    expect(settings().soundBackground).toBe(true)
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(3)
  })

  describe("while it is on", () => {
    beforeEach(() => act(async () => settings().setSoundBackground(true)))

    it("keeps the look a church picks", async () => {
      await click(document.querySelector('[role="radio"][value="rays"]'))
      expect(settings().soundLook).toBe("rays")
    })

    it("takes one to four colours of a church's own", async () => {
      await tab("My own")
      expect(settings().soundColours).toBe("own")
      while (button("Add a colour")) await click(button("Add a colour"))
      expect(settings().soundOwnColours).toHaveLength(4)
      expect(new Set(settings().soundOwnColours).size).toBe(4)

      await act(async () => settings().setSoundOwnColours(["#112233"]))
      await click(button("Colour 1, now #112233"))
      expect(button("Remove this colour")).toBeUndefined()
    })

    it("says where church colours come from while there are none", async () => {
      await tab("Church")
      expect(document.body.textContent).toContain("No church colours yet")
      act(() => useBrandStore.setState({ colours: ["#ff0000"] }))
      expect(document.body.textContent).toContain("Your church's colours")
    })

    it("says when it is paused or stuck, with the way on", async () => {
      act(() => useSoundBackground.setState({ paused: true }))
      expect(document.body.textContent).toContain("Paused for now")
      await click(button("Resume"))
      expect(useSoundBackground.getState().paused).toBe(false)
      act(() => useSoundBackground.setState({ stuck: "busy" }))
      expect(document.body.textContent).toContain("this computer is busy")
      await click(button("Try again"))
      expect(useSoundBackground.getState().stuck).toBeNull()
    })

    it("says when the chosen input is gone, and never swaps it for another", () => {
      act(() => {
        settings().setSoundDeviceId("mixer")
        useAudioStore.setState({ listed: true, devices: [] })
      })
      expect(document.body.textContent).toContain("mixer · not found")
      expect(document.body.textContent).toContain("isn't sending any sound")
      expect(settings().soundDeviceId).toBe("mixer")
    })

    it("shows that it hears the music", () => {
      expect(document.body.textContent).toContain("No music yet")
      act(() => useSoundBackground.setState({ level: { low: 0.5, mid: 0.2, high: 0.1 } }))
      expect(document.body.textContent).toContain("Hearing the music")
      expect(document.querySelectorAll("[data-lit]")).toHaveLength(24)
    })
  })
})
