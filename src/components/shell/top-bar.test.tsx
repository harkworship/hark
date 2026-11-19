// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { Said } from "@/components/desks/said"
import { type PieceId } from "@/desks/model"
import { desks } from "@/desks/store"
import { island } from "@/engine/island"
import { TopBar } from "./top-bar"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  desks.reset()
  island.reset()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() =>
    root.render(
      <>
        <TopBar />
        <Said />
      </>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

const status = () => document.querySelector('[role="status"]')!

describe("Add piece", () => {
  it("adds the piece on select, and says so once the menu has stopped hiding the window", async () => {
    act(() => {
      desks.startEdit()
      desks.removePiece("heard")
    })
    // Whether the menu was still up when the piece went in.
    const menuWhenAdded: boolean[] = []
    const add = desks.add.bind(desks)
    vi.spyOn(desks, "add").mockImplementation((id: PieceId) => {
      menuWhenAdded.push(document.querySelector('[role="menu"]') !== null)
      return add(id)
    })
    // Whether the status line was hidden from readers each time its words changed.
    const hiddenWhenSaid: (Element | null)[] = []
    const watch = new MutationObserver(() =>
      hiddenWhenSaid.push(status().closest('[aria-hidden="true"]')),
    )
    watch.observe(status(), { childList: true, characterData: true, subtree: true })

    const trigger = document.querySelector<HTMLElement>('button[title="Add piece"]')!
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      )
    })
    // The open menu hides the rest of the window, status line included.
    expect(status().closest('[aria-hidden="true"]')).not.toBeNull()
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (m) => m.textContent === "Heard today",
    )!
    act(() => item.click())
    // The piece does not wait for the menu to finish closing. Only the words do.
    expect(menuWhenAdded).toEqual([true])
    expect(desks.get().edit!.draft.heard).toBeDefined()

    await act(() =>
      vi.waitFor(() => expect(status().textContent!.trim()).toBe("Heard today added")),
    )
    watch.disconnect()
    expect(hiddenWhenSaid.length).toBeGreaterThan(0)
    expect(hiddenWhenSaid.every((h) => h === null)).toBe(true)
  })
})
