// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { useSettingsStore } from "@/stores/settings-store"
import { KeyField } from "./keys-section"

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
})
