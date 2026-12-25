// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { FrameControls } from "./frame-controls"
import type { MediaItem } from "@/types"

const photo: MediaItem = {
  id: "p1",
  kind: "image",
  src: "asset://photo.jpg",
  path: "/photo.jpg",
  name: "photo",
  fit: "contain",
  loop: false,
  mute: false,
}

describe("frame controls", () => {
  let root: Root
  let host: HTMLDivElement
  const apply = vi.fn()

  const render = (media: MediaItem) =>
    act(() => root.render(<FrameControls media={media} apply={apply} />))
  const button = (title: string) => host.querySelector<HTMLButtonElement>(`[title="${title}"]`)!

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    apply.mockClear()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("zooms in a step and says the zoom", async () => {
    await render(photo)
    expect(host.textContent).toContain("100%")
    expect(button("Zoom out").disabled).toBe(true)
    act(() => button("Zoom in").click())
    expect(apply).toHaveBeenCalledWith({ frame: expect.objectContaining({ zoom: 1.25, x: 0.5 }) })
  })

  it("moves the zoomed part with the arrow keys and resets with 0", async () => {
    await render({
      ...photo,
      frame: { zoom: 2, x: 0.5, y: 0.5, flip: false, brightness: 0, contrast: 0 },
    })
    const pad = host.querySelector<HTMLElement>('[role="group"]')!
    expect(host.querySelector('[data-slot="frame-window"]')).not.toBeNull()
    /** Press a key, and say whether the page still gets it, to scroll by. */
    const press = (key: string) => {
      const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      act(() => void pad.dispatchEvent(e))
      return !e.defaultPrevented
    }
    for (const [key, to] of [
      ["ArrowLeft", { x: 0.45, y: 0.5 }],
      ["ArrowRight", { x: 0.55, y: 0.5 }],
      ["ArrowUp", { x: 0.5, y: 0.45 }],
      ["ArrowDown", { x: 0.5, y: 0.55 }],
    ] as const) {
      expect(press(key), key).toBe(false)
      expect(apply, key).toHaveBeenLastCalledWith({
        frame: expect.objectContaining({ ...to, zoom: 2 }),
      })
    }
    expect(press("PageDown")).toBe(true)
    press("0")
    expect(apply).toHaveBeenLastCalledWith({ frame: expect.objectContaining({ zoom: 1, x: 0.5 }) })
  })

  it("zooms on Ctrl and scroll or a pinch, and leaves a plain scroll to the page", async () => {
    await render(photo)
    const pad = host.querySelector<HTMLElement>('[role="group"]')!
    const wheel = (init: WheelEventInit) => {
      const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })
      act(() => void pad.dispatchEvent(e))
      return e
    }
    expect(wheel({ deltaY: -100 }).defaultPrevented).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    // Ctrl and scroll would zoom the whole window if it were let through.
    expect(wheel({ deltaY: -100, ctrlKey: true }).defaultPrevented).toBe(true)
    expect(apply).toHaveBeenLastCalledWith({ frame: expect.objectContaining({ zoom: 1.25 }) })
    // A pinch sends many small moves, which add up to one step.
    apply.mockClear()
    for (let i = 0; i < 10; i++) wheel({ deltaY: -5, ctrlKey: true })
    expect(apply).toHaveBeenCalledTimes(1)
  })

  describe("dragging the box", () => {
    /** Half the picture each way, so the box is the middle of a pad 100 px square. */
    const half = { zoom: 2, x: 0.5, y: 0.5, flip: false, brightness: 0, contrast: 0 }
    const pad = () => host.querySelector<HTMLElement>('[role="group"]')!
    const fire = (type: string, clientX: number, clientY: number) =>
      act(() => {
        pad().dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }))
      })
    const showing = async (media: MediaItem) => {
      await render(media)
      pad().getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
      pad().setPointerCapture = vi.fn()
      pad().hasPointerCapture = () => false
    }
    const moved = () => {
      const { x, y } = apply.mock.lastCall![0].frame
      return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) }
    }

    it.each([
      ["middle", 50, 50],
      ["top left corner", 25, 25],
      ["bottom right corner", 75, 75],
    ])("holds the box by its %s, and it doesn't jump", async (_, x, y) => {
      await showing({ ...photo, frame: half })
      fire("pointerdown", x, y)
      expect(apply).not.toHaveBeenCalled()
      fire("pointermove", x + 5, y - 10)
      expect(moved()).toEqual({ x: 0.6, y: 0.3 })
    })

    it("centres the box on a press outside it, and stops at the picture's edge", async () => {
      await showing({ ...photo, frame: half })
      fire("pointerdown", 50, 80)
      expect(moved()).toEqual({ x: 0.5, y: 1 })
      fire("pointermove", 30, 60)
      expect(moved()).toEqual({ x: 0.1, y: 0.7 })
    })

    it("leaves the box where it is once the pointer lets go", async () => {
      await showing({ ...photo, frame: half })
      fire("pointerdown", 50, 50)
      fire("pointerup", 50, 50)
      fire("pointermove", 90, 90)
      expect(apply).not.toHaveBeenCalled()
    })

    it("moves nothing while the whole picture shows", async () => {
      await showing(photo)
      fire("pointerdown", 90, 90)
      fire("pointermove", 10, 10)
      expect(apply).not.toHaveBeenCalled()
    })
  })

  it("mirrors, and offers Reset only once something is changed", async () => {
    await render(photo)
    expect(host.textContent).not.toContain("Reset")
    act(() => button("Mirror left to right").click())
    expect(apply).toHaveBeenCalledWith({ frame: expect.objectContaining({ flip: true }) })
    await render({
      ...photo,
      frame: { zoom: 1, x: 0.5, y: 0.5, flip: true, brightness: 0, contrast: 0 },
    })
    act(() => button("Back to the picture as fitted").click())
    expect(apply).toHaveBeenLastCalledWith({ frame: undefined })
  })
})
