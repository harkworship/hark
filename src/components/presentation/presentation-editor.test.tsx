// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { usePresentationStore } from "@/stores/presentation-store"
import { Island } from "@/components/shell/island"
import { PresentationEditor } from "./presentation-editor"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // jsdom has no layout, so the editor's canvas gets a stand-in observer.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  island.reset()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() =>
    root.render(
      <>
        <Island />
        <PresentationEditor />
      </>,
    ),
  )
})

afterEach(() => {
  act(() => {
    usePresentationStore.getState().closeEditor()
    root.unmount()
  })
  host.remove()
  island.reset()
})

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`No ${name} button`)
  return found
}

describe("PresentationEditor", () => {
  it("shows Theme saved inside the editor, which covers the island", () => {
    act(() => usePresentationStore.getState().openNew())
    act(() => button("Save as theme").click())
    act(() => button("Save theme").click())

    const editor = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      d.textContent?.includes("Presentation Editor"),
    )
    const slot = editor?.querySelector('[data-slot="dialog-notices"]')
    expect(slot?.textContent).toContain("Theme saved")
    // The editor's focus trap holds the keyboard, so the slot's Dismiss works from there.
    const dismiss = slot?.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')
    expect(dismiss?.className).not.toContain("hidden")
    act(() => dismiss?.click())
    expect(editor?.querySelector('[data-slot="dialog-notices"]')).toBeNull()
  })

  it("dims the editor under a dialog opened over it, and shows notices in that dialog", () => {
    act(() => usePresentationStore.getState().openNew())
    // The test before saved a theme, which the deck now uses. Start from none.
    act(() => usePresentationStore.setState({ activeThemeId: null }))
    act(() => button("Save as theme").click())
    act(() => island.notify({ tone: "error", title: "Could not save" }))

    const z = (el: Element) => Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(el.className)?.[1])
    const editor = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      d.textContent?.includes("Presentation Editor"),
    )!
    const naming = document.querySelector('[data-slot="dialog-content"]')!
    expect(naming.textContent).toContain("Save theme")
    const dim = document.querySelector('[data-slot="dialog-overlay"]')!
    // The naming dialog's dim is on the editor's layer and later on the body, so it covers it.
    expect(z(dim)).toBeGreaterThanOrEqual(z(editor))
    expect(editor.compareDocumentPosition(dim) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The notice shows in the dialog on top, not under its dim in the editor.
    const shown = (d: Element) =>
      d.querySelector<HTMLElement>('[data-slot="dialog-notices"]')?.hidden === false
    expect(shown(naming)).toBe(true)
    expect(shown(editor)).toBe(false)
  })
  it("keeps the theme name and buttons in view under several errors", () => {
    act(() => usePresentationStore.getState().openNew())
    act(() => button("Save as theme").click())
    act(() => {
      for (let n = 1; n <= 3; n++)
        island.notify({ tone: "error", title: `Could not save ${n}`, detail: "Disk full" })
    })

    const naming = [...document.querySelectorAll('[data-slot="dialog-content"]')].find((d) =>
      d.textContent?.includes("Save theme"),
    )!
    const slot = naming.querySelector<HTMLElement>('[data-slot="dialog-notices"]')!
    expect(slot.querySelectorAll('[data-slot="notice"]')).toHaveLength(3)
    const classes = slot.className.split(/\s+/)
    // A row in the dialog's flow, not a layer over the form.
    expect(classes).not.toContain("absolute")
    expect(classes).not.toContain("fixed")
    // Its height is capped and it scrolls inside, so the form keeps its room.
    expect(classes).toEqual(expect.arrayContaining(["max-h-36", "shrink-0", "overflow-y-auto"]))
    // It comes after the name field and the buttons, on screen and for Tab.
    const name = naming.querySelector('input[placeholder="Theme name"]')!
    const save = button("Save theme")
    for (const el of [name, save])
      expect(el.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(naming.lastElementChild).toBe(slot)
  })
})
