// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/api/window", () => ({ availableMonitors: vi.fn(() => Promise.resolve([])) }))

import { island } from "@/engine/island"
import { BroadcastSettings } from "./broadcast-settings"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  island.reset()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  island.reset()
})

describe("BroadcastSettings", () => {
  it("scrolls its form above the notice row, so notices never cover its controls", async () => {
    act(() => island.notify({ tone: "error", title: "Could not open the output" }))
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} />))

    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
    const notices = content.querySelector<HTMLElement>('[data-slot="dialog-notices"]')!
    const tabs = content.querySelector<HTMLElement>('[data-slot="tabs"]')!
    expect(notices.textContent).toContain("Could not open the output")

    // The dialog doesn't scroll as a whole. Its form scrolls in a body of its own.
    expect(content.className).toMatch(/(^|\s)overflow-hidden(\s|$)/)
    expect(content.className).toMatch(/(^|\s)flex-col(\s|$)/)
    expect(tabs.className).toMatch(/(^|\s)overflow-y-auto(\s|$)/)
    expect(tabs.className).toMatch(/(^|\s)min-h-0(\s|$)/)
    // The body's negative margins widen it to the dialog's edges. A fixed width
    // would only shift it left, so the column stretches it instead.
    expect(tabs.className).not.toMatch(/(^|\s)w-/)
    // The notices are a row after the body, not in it and not laid over it.
    expect(tabs.contains(notices)).toBe(false)
    expect(notices.parentElement).toBe(content)
    expect(tabs.compareDocumentPosition(notices)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(notices.className).not.toMatch(/(^|\s)(absolute|sticky|fixed)(\s|$)/)
    expect(notices.className).toMatch(/(^|\s)shrink-0(\s|$)/)
  })
})
