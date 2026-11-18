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
    expect(dismiss?.className).not.toContain("modal-open:hidden")
    act(() => dismiss?.click())
    expect(editor?.querySelector('[data-slot="dialog-notices"]')).toBeNull()
  })
})
