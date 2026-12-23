// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  convertFileSrc: (p: string) => p,
}))

import type { Slide } from "@/types/presentation"
import { ScaledSlideView, type SlideLayer } from "./slide-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // jsdom has no layout, so report a 16:9 box straight away.
  globalThis.ResizeObserver = class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe() {
      this.cb(
        [{ contentRect: { width: 1600, height: 900 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      )
    }
    unobserve() {}
    disconnect() {}
  }
})

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

const WHITE = { type: "solid", color: "#ffffff", gradient: null } as Slide["background"]

function slide(size: { w: number; h: number }, fromPowerPoint: boolean): Slide {
  return {
    id: "s",
    background: WHITE,
    elements: [],
    size,
    ...(fromPowerPoint && { origin: { sldId: 256, hash: "h" } }),
  }
}

function draw(s: Slide, layer: SlideLayer) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<ScaledSlideView slide={s} videos="still" layer={layer} />))
  return host.firstElementChild as HTMLElement
}

const white = (el: Element | null) => (el as HTMLElement | null)?.style.backgroundColor

describe("ScaledSlideView bars", () => {
  it.each(["background", "all"] as const)(
    "puts a 4:3 PowerPoint slide in black bars on the %s layer",
    (layer) => {
      const outer = draw(slide({ w: 1440, h: 1080 }, true), layer)
      expect(outer.className).toContain("bg-black")
      expect(outer.style.backgroundColor).toBe("")
      // The white is drawn only inside the slide's own box.
      const painted = [...outer.querySelectorAll<HTMLElement>("div")].filter(
        (d) => white(d) === "rgb(255, 255, 255)",
      )
      expect(painted).toHaveLength(1)
    },
  )

  it("leaves the foreground layer clear, so the slide's own background shows between the bars", () => {
    const outer = draw(slide({ w: 1440, h: 1080 }, true), "foreground")
    expect(outer.className).not.toContain("bg-black")
    expect(outer.style.backgroundColor).toBe("")
  })

  it("sizes the barred background to the slide's shape", () => {
    const outer = draw(slide({ w: 1440, h: 1080 }, true), "background")
    const box = outer.firstElementChild as HTMLElement
    expect(box.style.width).toBe("min(100cqw, 133.33333333333331cqh)")
  })

  it("keeps filling the screen for a 4:3 slide made in Hark", () => {
    const outer = draw(slide({ w: 1440, h: 1080 }, false), "all")
    expect(outer.className).not.toContain("bg-black")
    expect(white(outer)).toBe("rgb(255, 255, 255)")
  })

  it("keeps filling the screen for a 16:9 PowerPoint slide", () => {
    const outer = draw(slide({ w: 1920, h: 1080 }, true), "background")
    expect(outer.className).not.toContain("bg-black")
    expect(white(outer)).toBe("rgb(255, 255, 255)")
  })
})
