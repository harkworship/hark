// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const handlers: ((e: { payload: unknown }) => void)[] = []
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.push(handler)
    return Promise.resolve(() => {})
  }),
  emit: vi.fn(() => Promise.resolve()),
}))

import { IdentifyBadge } from "./identify-badge"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  handlers.length = 0
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const identify = () =>
  act(async () => {
    await Promise.resolve()
    for (const h of handlers) h({ payload: { live: 1, stage: 2, ms: 5000 } })
  })

describe("IdentifyBadge", () => {
  it("shows its screen's number", async () => {
    await act(async () => root.render(<IdentifyBadge screen="live" />))
    await identify()
    expect(host.textContent).toBe("1")
  })

  it("goes at once when something reaches the room, and stays gone", async () => {
    await act(async () => root.render(<IdentifyBadge screen="live" />))
    await identify()
    await act(async () => root.render(<IdentifyBadge screen="live" hide />))
    expect(host.textContent).toBe("")
    await act(async () => root.render(<IdentifyBadge screen="live" />))
    expect(host.textContent).toBe("")
  })

  it("ignores a late Identify while something is up", async () => {
    await act(async () => root.render(<IdentifyBadge screen="live" hide />))
    await identify()
    expect(host.textContent).toBe("")
  })
})
