// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { type Layout, templateLayout } from "@/desks/model"
import { activeDesk, desks } from "@/desks/store"
import { island } from "@/engine/island"
import { NewDeskDialog } from "./desk-menu"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
const onOpenChange = vi.fn()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // The radio cards measure themselves. jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  desks.reset()
  island.reset()
  // New desks copy the one you are on, so start somewhere that is not Main.
  desks.switchTo("sermon")
  root = createRoot(document.body.appendChild(document.createElement("div")))
  act(() => root.render(<NewDeskDialog open onOpenChange={onOpenChange} />))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
})

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function create(name: string, start: string) {
  type(document.querySelector<HTMLInputElement>('input[placeholder="Youth night"]')!, name)
  const card = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) =>
    r.textContent!.startsWith(start),
  )!
  act(() => card.click())
  expect(card.getAttribute("aria-checked")).toBe("true")
  const submit = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Create desk",
  )!
  act(() => submit.click())
}

describe("NewDeskDialog", () => {
  it.each<[string, Layout]>([
    ["This desk", templateLayout("sermon")],
    ["Empty", {}],
    ["Main", templateLayout("main")],
    ["Worship", templateLayout("worship")],
    ["Sermon", templateLayout("sermon")],
  ])("makes a desk from %s and goes to it", (start, pieces) => {
    create("Youth", start)
    const desk = activeDesk(desks.get())
    expect(desk.name).toBe("Youth")
    expect(desk.pieces).toEqual(pieces)
    expect(desks.get().desks).toHaveLength(4)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
