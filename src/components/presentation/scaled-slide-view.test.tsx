// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  convertFileSrc: (p: string) => p,
}))

import type { ImageElement, Slide, SlideElement } from "@/types/presentation"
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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

/** A picture laid over the slide, as decks saved out as pictures have. */
function picture(box: Partial<ImageElement>): ImageElement {
  return {
    id: "p",
    type: "image",
    src: "deck-media/a.png",
    fit: "cover",
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    ...box,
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

  // The white behind the picture is never seen in PowerPoint, so on a 16:10
  // projector it mustn't light up above and below the slide.
  it.each(["background", "all"] as const)(
    "puts a 16:9 PowerPoint slide that is one whole picture in black bars on the %s layer",
    (layer) => {
      const s = { ...slide({ w: 1920, h: 1080 }, true), elements: [picture({ x: 2, w: 1917 })] }
      expect(draw(s, layer).className).toContain("bg-black")
    },
  )

  it.each<[string, boolean, Partial<ImageElement>]>([
    ["made in Hark", false, {}],
    ["whose picture leaves an edge free", true, { w: 1800 }],
    ["whose picture stops above the bottom", true, { h: 900 }],
    ["whose picture is see-through", true, { opacity: 0.5 }],
    ["whose picture is turned", true, { rotation: 10 }],
    ["whose picture is hidden", true, { hidden: true }],
  ])("keeps filling the screen for a 16:9 slide %s", (_, fromPowerPoint, box) => {
    const s = { ...slide({ w: 1920, h: 1080 }, fromPowerPoint), elements: [picture(box)] }
    expect(draw(s, "background").className).not.toContain("bg-black")
  })
})

describe("ScaledSlideView with one picture over the whole slide", () => {
  const words = { ...picture({ w: 400, h: 200, zIndex: 2 }), id: "logo", src: "logo.png" }
  const shown = (
    layer: SlideLayer,
    fromPowerPoint = false,
    elements: SlideElement[] = [words, picture({})],
  ) => {
    const s = { ...slide({ w: 1920, h: 1080 }, fromPowerPoint), elements }
    return [...draw(s, layer).querySelectorAll("img")]
  }
  const names = (imgs: HTMLImageElement[]) => imgs.map((img) => img.getAttribute("src"))

  // Faded in with the items instead, the bare paper would light up the room
  // between two slides like this.
  it.each([
    ["made in Hark", false],
    ["from PowerPoint", true],
  ])(
    "draws the picture with the background, and only there, on a slide %s",
    (_, fromPowerPoint) => {
      expect(names(shown("background", fromPowerPoint))).toEqual(["deck-media/a.png"])
      expect(names(shown("foreground", fromPowerPoint))).toEqual(["logo.png"])
      expect(names(shown("all", fromPowerPoint))).toEqual(["deck-media/a.png", "logo.png"])
    },
  )

  it("puts it where the slide's other items sit", () => {
    const [img] = shown("background", false, [picture({ x: -20, w: 1960 })])
    const box = img!.closest<HTMLElement>("[data-view-eid]")!
    expect([box.style.left, box.style.width]).toEqual(["-20px", "1960px"])
    const slideBox = box.closest<HTMLElement>("[style*='scale(']")!
    expect(slideBox.style.transform).toBe(`translate(-50%, -50%) scale(${1600 / 1920})`)
  })

  it.each(["background", "foreground"] as const)(
    "has the %s layer whole in its first drawing, so a cut never shows bare paper",
    (layer) => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          disconnect() {}
        },
      )
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(960)
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(540)
      const [img] = shown(layer)
      expect(img!.closest<HTMLElement>("[style*='scale(']")!.style.transform).toContain(
        "scale(0.5)",
      )
    },
  )

  it("draws it straight away instead of when the browser finds the time", () => {
    const [img] = shown("background")
    expect([img!.getAttribute("loading"), img!.getAttribute("decoding")]).toEqual([null, "sync"])
  })
})
