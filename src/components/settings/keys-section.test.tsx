// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { useServiceKeys } from "@/lib/service-keys"
import { useSettingsStore } from "@/stores/settings-store"
import { KeyField, KeysSection } from "./keys-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useSettingsStore.setState({ deepgramApiKey: null })
  useServiceKeys.setState({
    deepgram: { status: "idle", draft: "", request: 0 },
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("KeyField", () => {
  it("gives each field its own ids when setup and Settings both show one", () => {
    // Opening API Keys from setup puts a second Deepgram field on the page.
    act(() =>
      root.render(
        <>
          <section data-field="setup">
            <KeyField service="deepgram" />
          </section>
          <section data-field="settings">
            <KeyField service="deepgram" />
          </section>
        </>,
      ),
    )
    const ids = [...host.querySelectorAll("[id]")].map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const field of host.querySelectorAll("section")) {
      const input = field.querySelector("input")!
      // The label and status line belong to the field they sit in.
      expect(document.getElementById(field.querySelector("label")!.htmlFor)).toBe(input)
      const status = document.getElementById(input.getAttribute("aria-describedby")!)
      expect(field.contains(status)).toBe(true)
    }
  })
  describe("buttons that go once pressed hand focus to the key field", () => {
    const button = (name: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!
    const field = () => host.querySelector("input")!

    beforeEach(() => {
      useSettingsStore.setState({ deepgramApiKey: "dg-key-1234" })
      act(() => root.render(<KeyField service="deepgram" />))
    })

    it("from Replace key", () => {
      act(() => button("Replace key").click())
      expect(button("Replace key")).toBeUndefined()
      expect(document.activeElement).toBe(field())
    })

    it("from Remove key", () => {
      // Remove key asks once more, and the confirming Remove is the button that goes.
      act(() => button("Remove key").click())
      act(() => button("Remove").click())
      expect(useSettingsStore.getState().deepgramApiKey).toBeNull()
      expect(document.activeElement).toBe(field())
    })

    it("from Keep current key", () => {
      act(() => button("Replace key").click())
      act(() => field().blur())
      act(() => button("Keep current key").click())
      expect(button("Keep current key")).toBeUndefined()
      expect(document.activeElement).toBe(field())
    })

    it("from Check key", async () => {
      act(() => button("Replace key").click())
      act(() =>
        useServiceKeys.setState({
          deepgram: { status: "editing", draft: "dg-new-5678", request: 0 },
        }),
      )
      act(() => field().blur())
      await act(async () => button("Check key").click())
      expect(document.activeElement).toBe(field())
    })
  })

  describe("Paste new key, after the last one was rejected", () => {
    const field = () => host.querySelector("input")!
    const button = (name: string) =>
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
      )!
    const clipboard = (readText: () => Promise<string>) =>
      Object.defineProperty(navigator, "clipboard", { value: { readText }, configurable: true })

    beforeEach(() => {
      useServiceKeys.setState({ deepgram: { status: "rejected", draft: "bad-key", request: 0 } })
      act(() => root.render(<KeyField service="deepgram" />))
    })

    afterEach(() => void Reflect.deleteProperty(navigator, "clipboard"))

    it.each([
      ["may not read the clipboard", () => Promise.reject(new Error("denied"))],
      ["finds nothing on it", () => Promise.resolve("  ")],
    ])("empties the field for Ctrl+V when Hark %s", async (_when, readText) => {
      clipboard(readText)
      expect(field().value).toBe("bad-key")
      expect(field().getAttribute("aria-invalid")).toBe("true")
      await act(async () => button("Paste new key").click())
      expect(field().value).toBe("")
      expect(field().getAttribute("aria-invalid")).toBeNull()
      expect(host.textContent).not.toContain("rejected")
      expect(document.activeElement).toBe(field())
    })
  })

  it("says a saved key is saved, not connected, since it is checked only when saved", () => {
    useSettingsStore.setState({ deepgramApiKey: "dg-key-1234" })
    act(() => root.render(<KeysSection />))
    expect(host.textContent).toContain("Key saved")
    expect(host.textContent).not.toContain("Connected")
  })
})
