// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { setProgress } from "@/engine/program-progress"
import { MediaControls } from "./media-controls"
import type { MediaItem } from "@/types"

const clip: MediaItem = {
  id: "v1",
  kind: "video",
  src: "asset://clip.mp4",
  path: "/clip.mp4",
  name: "clip",
  fit: "cover",
  loop: false,
  mute: false,
  inPoint: 2,
  outPoint: 6,
}

describe("media controls scrubber", () => {
  let root: Root
  let host: HTMLDivElement
  const onPatch = vi.fn()

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    onPatch.mockClear()
    setProgress({ currentTime: 3, duration: 10 })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<MediaControls media={clip} live onPatch={onPatch} />))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    setProgress({ currentTime: 0, duration: 0 })
    vi.unstubAllGlobals()
  })

  /** Click the bar at a fraction of its width. The bar spans the whole file. */
  function clickAt(fraction: number) {
    const bar = host.querySelector<HTMLDivElement>('[title="Click to seek"]')!
    bar.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
    act(() =>
      bar.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: fraction * 100 })),
    )
  }

  it("lands a seek inside the trim", () => {
    clickAt(0.9)
    expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 6 })
    clickAt(0.05)
    expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 2 })
    clickAt(0.4)
    expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 4 })
  })
})
