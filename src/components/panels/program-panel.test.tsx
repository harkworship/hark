// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// A small backend: it keeps the live frame across a reload of this window and
// tells every listener when the frame changes, as live_output.rs does.
const backend = vi.hoisted(() => ({
  frame: null as Record<string, unknown> | null,
  listeners: new Map<string, Set<(e: { payload: unknown }) => void>>(),
}))
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn((cmd: string, args?: { payload?: Record<string, unknown> }) => {
    if (cmd === "live_output_is_open") return Promise.resolve(true)
    if (cmd === "get_live_output") return Promise.resolve(backend.frame)
    if (cmd === "set_live_output") {
      backend.frame = args?.payload ?? null
      for (const h of backend.listeners.get("live-output-changed") ?? [])
        h({ payload: backend.frame })
    }
    return Promise.resolve(null)
  }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, h: (e: { payload: unknown }) => void) => {
    const set = backend.listeners.get(event) ?? new Set()
    set.add(h)
    backend.listeners.set(event, set)
    return Promise.resolve(() => set.delete(h))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startOutputEvents } from "@/engine/outputs"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { ProgramPanel } from "./program-panel"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  // John 3:16 went to the room screen before the control window reloaded.
  backend.frame = {
    verse: { reference: "John 3:16", segments: [{ text: "For God so loved", verseNumber: 16 }] },
    media: null,
    slide: null,
    countdown: null,
  }
  useOutputStore.setState({ outputOpen: false, retainedOnAir: false })
  useBroadcastStore.setState({
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
    preBlackProgram: null,
    preBlackMedia: null,
    preBlackSlide: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  host.remove()
})

/** Start as the reloaded window does, and wait for the backend's answers. */
async function reload() {
  stop = startOutputEvents()
  await act(async () => root.render(<ProgramPanel />))
  for (let i = 0; i < 3; i++) await act(async () => {})
}

const title = () => host.querySelector('[data-slot="empty-state"] p')?.textContent
const black = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Black")!

describe("On screen after the control window reloads", () => {
  it("says the room still shows the old frame, and Black clears it", async () => {
    await reload()
    expect(useOutputStore.getState()).toMatchObject({ outputOpen: true, retainedOnAir: true })
    expect(title()).toBe("Still on the room screen")
    expect(black().disabled).toBe(false)

    await act(async () => black().click())
    // The room frame is empty now, and the panel is back to its plain words.
    expect(backend.frame).toMatchObject({ verse: null, media: null, slide: null, countdown: null })
    expect(useOutputStore.getState().retainedOnAir).toBe(false)
    expect(title()).toBe("Nothing on screen")
    expect(black().disabled).toBe(true)
  })

  it("is back to normal once something new is taken", async () => {
    await reload()
    expect(title()).toBe("Still on the room screen")
    useBroadcastStore.setState({
      preview: { reference: "Psalm 23:1", segments: [{ text: "The Lord", verseNumber: 1 }] },
    })
    await act(async () => useBroadcastStore.getState().take())
    expect(host.querySelector('[data-slot="empty-state"]')).toBeNull()
    await act(async () => black().click())
    expect(title()).toBe("Nothing on screen")
  })

  it("says nothing is on screen when the room frame was empty", async () => {
    backend.frame = null
    await reload()
    expect(title()).toBe("Nothing on screen")
    expect(black().disabled).toBe(true)
  })
})
