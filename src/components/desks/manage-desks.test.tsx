// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { desks } from "@/desks/store"
import { island } from "@/engine/island"
import { ManageDesksDialog } from "./manage-desks"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
const onOpenChange = vi.fn()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  desks.reset()
  island.reset()
  onOpenChange.mockClear()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<ManageDesksDialog open onOpenChange={onOpenChange} onNew={() => {}} />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const names = () => desks.get().desks.map((d) => d.name)
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text)!

function key(el: Element, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }))
  })
}

function startRename(name: string) {
  const label = [...document.querySelectorAll("span")].find((s) => s.textContent === name)!
  act(() => {
    label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  })
  return byLabel(`Name for ${name}`) as HTMLInputElement
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("ManageDesksDialog", () => {
  it("lists the desks with their keys", () => {
    expect(document.body.textContent).toContain("Main⌥1")
    expect(document.body.textContent).toContain("Sermon⌥3")
  })

  it("renames on Enter", () => {
    const input = startRename("Worship")
    type(input, "Songs")
    key(input, "Enter")
    expect(names()).toEqual(["Main", "Songs", "Sermon"])
    expect(byLabel("Name for Worship")).toBeNull()
  })

  it("backs out of a rename on Esc without saving or closing", () => {
    const input = startRename("Worship")
    type(input, "Songs")
    key(input, "Escape")
    expect(names()).toEqual(["Main", "Worship", "Sermon"])
    expect(byLabel("Name for Worship")).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it("asks before deleting, and Keep leaves the desk alone", async () => {
    const openDelete = () => {
      key(byLabel("More for Sermon"), "Enter")
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (m) => m.textContent === "Delete…",
      )!
      act(() => item.click())
    }
    openDelete()
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "Delete Sermon? Its layout is gone for good.",
    )
    act(() => button("Keep").click())
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(names()).toEqual(["Main", "Worship", "Sermon"])

    openDelete()
    act(() => button("Delete").click())
    expect(names()).toEqual(["Main", "Worship"])
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(byLabel("Move Worship"))

    // Nothing is left to back out of, so the next Esc closes the dialog.
    key(document.activeElement!, "Escape")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("moves a desk with the arrow keys on its grip", () => {
    key(byLabel("Move Sermon"), "ArrowUp")
    expect(names()).toEqual(["Main", "Sermon", "Worship"])
    key(byLabel("Move Main"), "ArrowUp")
    expect(names()).toEqual(["Main", "Sermon", "Worship"])
  })

  it("closes on Done", () => {
    act(() => button("Done").click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
