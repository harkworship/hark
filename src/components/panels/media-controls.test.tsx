// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

const { warn, buttonRenders } = vi.hoisted(() => ({ warn: vi.fn(), buttonRenders: vi.fn() }))
vi.mock("@/engine/notify", () => ({ notify: { warn } }))
vi.mock("@/components/ui/button", async () => {
  const real =
    await vi.importActual<typeof import("@/components/ui/button")>("@/components/ui/button")
  return {
    ...real,
    Button: (props: React.ComponentProps<typeof real.Button>) => {
      buttonRenders()
      return real.Button(props)
    },
  }
})

import { setProgramEnded, setProgress } from "@/engine/program-progress"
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
    warn.mockClear()
    buttonRenders.mockClear()
    setProgress({ currentTime: 3, duration: 10 })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<MediaControls media={clip} onPatch={onPatch} />))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    setProgress({ currentTime: 0, duration: 0 })
    setProgramEnded(false)
    vi.unstubAllGlobals()
  })

  it("offers Play again once the clip has ended, and restarts it", () => {
    expect(host.querySelector('[title="Pause"]')).not.toBeNull()
    act(() => setProgramEnded(true))
    expect(host.querySelector('[title="Pause"]')).toBeNull()
    const again = host.querySelector<HTMLButtonElement>('[title="Play again"]')!
    act(() => again.click())
    expect(onPatch).toHaveBeenLastCalledWith({ restartToken: 1, paused: false })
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

  describe("the playback slider", () => {
    const slider = () => host.querySelector<HTMLElement>('[role="slider"]')!
    function press(key: string, init: KeyboardEventInit = {}) {
      const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
      act(() => void slider().dispatchEvent(e))
      return e
    }

    it("says where the video is as a time", () => {
      act(() => setProgress({ currentTime: 65.4, duration: 220 }))
      expect(slider().getAttribute("aria-label")).toBe("Playback position")
      expect(slider().getAttribute("aria-valuemin")).toBe("0")
      expect(slider().getAttribute("aria-valuemax")).toBe("220")
      expect(slider().getAttribute("aria-valuenow")).toBe("65")
      expect(slider().getAttribute("aria-valuetext")).toBe("1:05 of 3:40")
      expect(slider().tabIndex).toBe(0)
    })

    it("seeks with the keys, and stays inside the trim", async () => {
      const long = { ...clip, inPoint: 10, outPoint: 100 }
      await act(async () => root.render(<MediaControls media={long} onPatch={onPatch} />))
      act(() => setProgress({ currentTime: 50, duration: 120 }))
      expect(press("ArrowRight").defaultPrevented).toBe(true)
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 55 })
      act(() => setProgress({ currentTime: 55, duration: 120 }))
      press("ArrowLeft")
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 50 })
      act(() => setProgress({ currentTime: 98, duration: 120 }))
      press("ArrowUp")
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 100 })
      act(() => setProgress({ currentTime: 100, duration: 120 }))
      press("Home")
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 10 })
    })

    it("adds up quick presses, and holds a repeating key until the video has moved", () => {
      act(() => setProgress({ currentTime: 20, duration: 120 }))
      const long = { ...clip, inPoint: undefined, outPoint: undefined }
      act(() => root.render(<MediaControls media={long} onPatch={onPatch} />))
      press("ArrowRight")
      press("ArrowRight")
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 30 })
      press("ArrowRight", { repeat: true })
      expect(onPatch).toHaveBeenCalledTimes(2)
      act(() => setProgress({ currentTime: 30, duration: 120 }))
      press("ArrowRight", { repeat: true })
      expect(onPatch).toHaveBeenLastCalledWith({ seekToken: 1, seekTime: 35 })
    })

    it("leaves other keys alone", () => {
      expect(press("b").defaultPrevented).toBe(false)
      expect(press("ArrowRight", { altKey: true }).defaultPrevented).toBe(false)
      expect(onPatch).not.toHaveBeenCalled()
    })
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

    it("keeps its distance from the pointer when it is grabbed beside the dot", () => {
      const el = handle("end")
      // The end sits at 60%. A press 10% to its right must not pull it there.
      fire(el, "pointerdown", 70)
      fire(el, "pointermove", 75)
      expect(el.style.left).toBe("65%")
      fire(el, "pointerup", 75)
      expect(onPatch).toHaveBeenLastCalledWith({ inPoint: 2, outPoint: 6.5 })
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
            <MediaControls media={clip} onPatch={onPatch} />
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

  describe("Set In and Set Out", () => {
    const press = (label: string) =>
      act(() =>
        [...host.querySelectorAll("button")]
          .find((b) => b.textContent === label)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true })),
      )

    it("sets both points from the playhead when they leave room", () => {
      setProgress({ currentTime: 4, duration: 10 })
      press("Set In")
      expect(onPatch).toHaveBeenLastCalledWith({ inPoint: 4 })
      setProgress({ currentTime: 5, duration: 10 })
      press("Set Out")
      expect(onPatch).toHaveBeenLastCalledWith({ outPoint: 5 })
      expect(warn).not.toHaveBeenCalled()
    })

    it("refuses an In at or after the Out point and says so", () => {
      setProgress({ currentTime: 6, duration: 10 })
      press("Set In")
      setProgress({ currentTime: 5.95, duration: 10 })
      press("Set In")
      expect(onPatch).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledWith("Set In before the Out point.")
    })

    it("refuses an Out at or before the In point and says so", () => {
      setProgress({ currentTime: 2, duration: 10 })
      press("Set Out")
      setProgress({ currentTime: 1, duration: 10 })
      press("Set Out")
      expect(onPatch).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith("Set Out after the In point.")
    })
  })

  it("does not render the controls on a timeupdate, only the scrubber", () => {
    const before = buttonRenders.mock.calls.length
    expect(before).toBeGreaterThan(0)
    act(() => setProgress({ currentTime: 4, duration: 10 }))
    act(() => setProgress({ currentTime: 4.25, duration: 10 }))
    expect(buttonRenders.mock.calls.length).toBe(before)
    expect(host.textContent).toContain("0:04")
  })
})
