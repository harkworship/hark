// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { usePresentationStore } from "@/stores/presentation-store"
import { PresentationsTab } from "./presentations-tab"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  const ps = usePresentationStore.getState()
  ps.openNew()
  ps.setTitle("Sunday")
  ps.saveEditor()
  ps.closeEditor()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  usePresentationStore.setState({ items: [], isEditorOpen: false, draft: null })
})

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name)!

describe("PresentationsTab deck card", () => {
  it("shows its actions to the keyboard and names Edit apart from Rename", async () => {
    await act(async () => root.render(<PresentationsTab />))
    const edit = button("Edit slides")
    const rename = button("Rename")
    expect(edit).toBeTruthy()
    expect(rename).toBeTruthy()
    expect(edit.title).toBe("Edit slides")
    // Different icons, so the two never look alike at 12px.
    const icon = (b: HTMLElement) => b.querySelector("svg")!.getAttribute("class")
    expect(icon(edit)).toContain("lucide-palette")
    expect(icon(rename)).toContain("lucide-pencil-line")

    for (const name of ["Edit slides", "Add to schedule", "Rename", "Remove from library"]) {
      const b = button(name)
      expect(b.title).toBe(name)
      // Hidden until hover, but a focused button, or any button in the card
      // having focus, shows the row.
      expect(b.className).toContain("opacity-0")
      expect(b.className).toContain("focus-visible:opacity-100")
      expect(b.className).toContain("group-focus-within:opacity-100")
    }

    await act(async () => edit.click())
    expect(usePresentationStore.getState().isEditorOpen).toBe(true)
  })
})

describe("PresentationsTab saved view", () => {
  beforeEach(() => localStorage.clear())

  it("saves the view when it is picked, not before", async () => {
    await act(async () => root.render(<PresentationsTab />))
    expect(localStorage.getItem("hark.presView")).toBeNull()

    const large = host.querySelector<HTMLButtonElement>('button[aria-pressed="false"][title]')!
    await act(async () => large.click())
    expect(localStorage.getItem("hark.presView")).toBe(large.title.toLowerCase())
  })

  it("saves the sort when it is changed", async () => {
    await act(async () => root.render(<PresentationsTab />))
    const select = host.querySelector<HTMLSelectElement>('select[title="Sort"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(
        select,
        "name",
      )
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(localStorage.getItem("hark.presSort")).toBe("name")
  })
})

describe("PresentationsTab rename field", () => {
  it("shows a focus ring", async () => {
    await act(async () => root.render(<PresentationsTab />))
    await act(async () => button("Rename").click())
    const field = host.querySelector<HTMLInputElement>("input")!
    expect(field.className).toContain("focus-visible:shadow-focus")
  })
})
