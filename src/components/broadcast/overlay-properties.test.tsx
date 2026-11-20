// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { ThemeShapeOverlay } from "@/types/broadcast"
import { OverlayProperties } from "./overlay-properties"

const ellipse = {
  id: "o1",
  type: "shape",
  shape: "ellipse",
  layer: "behind",
  x: 10,
  y: 20,
  w: 300,
  h: 200,
  rotation: 0,
  opacity: 1,
  zIndex: 1,
  fill: "#3b82f6",
  stroke: "#ffffff",
  strokeWidth: 0,
  radius: 0,
  shadow: null,
} as unknown as ThemeShapeOverlay

/** Type into a number field the way React sees a keystroke. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("overlay properties", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // The opacity and rotation sliders measure themselves.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    useBroadcastStore.setState({
      draftTheme: { ...structuredClone(BUILTIN_THEMES[0]), overlays: [ellipse] },
      selectedElement: { overlayId: "o1" },
    })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<OverlayProperties />))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    useBroadcastStore.setState({ draftTheme: null, selectedElement: null })
    vi.unstubAllGlobals()
  })

  it("keeps a typed width and height at zero or more", () => {
    const field = (label: string) =>
      Array.from(host.querySelectorAll("label"))
        .find((l) => l.querySelector("span")?.textContent === label)!
        .querySelector("input")!
    const overlay = () => useBroadcastStore.getState().draftTheme!.overlays![0]

    expect(field("W").min).toBe("0")
    expect(field("H").min).toBe("0")
    type(field("W"), "-50")
    type(field("H"), "-5")
    expect(overlay().w).toBe(0)
    expect(overlay().h).toBe(0)
    type(field("W"), "120")
    expect(overlay().w).toBe(120)
  })
})
