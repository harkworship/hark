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
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
const display = (name: string, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
  scaleFactor: 1,
})
vi.mock("@tauri-apps/api/window", () => ({
  // The projector at index 1 was unplugged, so the TV moved up into its place.
  availableMonitors: vi.fn(() =>
    Promise.resolve([display("Built-in Display", 0), display("Samsung TV", 3840)]),
  ),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { island } from "@/engine/island"
import { useOutputStore } from "@/stores/output-store"
import { BroadcastSettings } from "./broadcast-settings"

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
  }
})

beforeEach(() => {
  useOutputStore.setState({ monitorIndex: 1, outputOpen: true })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  island.reset()
})

async function openScreens() {
  await act(async () =>
    root.render(<BroadcastSettings open onOpenChange={() => {}} tab="output" />),
  )
  await act(async () => {})
}

const roomPicker = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="select-trigger"]')][0]

describe("the Screens dialog", () => {
  it("shows a lost display as not found, not the one in its old place", async () => {
    island.setScreenLost({ screen: "live", name: "Epson Projector", onScreen: null })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector not found")
    expect(roomPicker().textContent).not.toContain("Samsung TV")
  })

  it("shows the chosen display while nothing is lost", async () => {
    await openScreens()
    expect(roomPicker().textContent).toContain("Samsung TV")
  })
})
