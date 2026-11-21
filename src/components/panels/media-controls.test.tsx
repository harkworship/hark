// @vitest-environment jsdom
import { act, StrictMode } from "react"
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

  describe("trim drag", () => {
    function handle(which: "start" | "end") {
      const el = host.querySelector<HTMLDivElement>(`[title="Drag to set the ${which}"]`)!
      el.setPointerCapture = vi.fn()
      el.releasePointerCapture = vi.fn()
      el.hasPointerCapture = () => true
      const track = el.parentElement!
      track.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
      return el
    }
    const fire = (el: Element, type: string, x: number) =>
      act(() => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x }))
      })

    it("moves the handle while dragging without saving, and saves once on release", () => {
      const el = handle("start")
      // The clip is 10s long and the trim starts at 2s, so the handle sits at 20%.
      expect(el.style.left).toBe("20%")

      fire(el, "pointerdown", 20)
      fire(el, "pointermove", 30)
      expect(el.style.left).toBe("30%")
      expect(onPatch).not.toHaveBeenCalled()
      fire(el, "pointermove", 40)
      fire(el, "pointerup", 40)

      expect(onPatch).toHaveBeenCalledTimes(1)
      expect(onPatch).toHaveBeenCalledWith({ inPoint: 4, outPoint: 6 })
    })

    it("ignores moves from other pointers once released", () => {
      const el = handle("end")
      fire(el, "pointerdown", 60)
      fire(el, "pointerup", 80)
      onPatch.mockClear()
      fire(el, "pointermove", 10)
      fire(el, "pointerup", 10)

      expect(onPatch).not.toHaveBeenCalled()
    })

    it("saves once under StrictMode too", async () => {
      await act(async () =>
        root.render(
          <StrictMode>
            <MediaControls media={clip} live onPatch={onPatch} />
          </StrictMode>,
        ),
      )
      const el = handle("end")
      fire(el, "pointerdown", 60)
      fire(el, "pointermove", 90)
      fire(el, "pointerup", 90)

      expect(onPatch).toHaveBeenCalledTimes(1)
      expect(onPatch).toHaveBeenCalledWith({ inPoint: 2, outPoint: 9 })
    })
  })
})
