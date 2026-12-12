// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
// Setup's code is still on its way, as on a slow computer's first launch.
vi.mock("@/components/shell/first-launch", () => new Promise(() => {}))

import { startKeymap } from "@/engine/keymap"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { VerseRenderData } from "@/types"
import { FirstLaunch } from "./first-launch-gate"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void
const next: VerseRenderData = { reference: "John 3:16", segments: [] }

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useSettingsStore.setState({ setupDone: false })
  useBroadcastStore.setState({ preview: next, program: null })
  stop = startKeymap()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  host.remove()
})

describe("the setup gate while setup loads", () => {
  it("covers the desk and keeps the app's keys quiet", () => {
    act(() => root.render(<FirstLaunch />))
    expect(document.querySelector('[data-slot="first-launch-cover"]')).not.toBeNull()
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
      )
    })
    expect(useBroadcastStore.getState().program).toBeNull()
  })
})
