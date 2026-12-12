// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideElement } from "@/types/presentation"
import { fitPoint } from "../dropper"
import { sampleSlide } from "./sample"

const SVG = "http://www.w3.org/2000/svg"
const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

describe("where a point lands on a picture", () => {
  it("follows cover, contain, position and a flip", () => {
    // A 200 by 100 picture covering a 100 by 100 box loses 50 on each side.
    expect(fitPoint(200, 100, box(0, 0, 100, 100), "cover", "50% 50%", 0, 0)).toEqual({
      u: 50,
      v: 0,
    })
    // Pushed to the left, the picture's left edge shows.
    expect(fitPoint(200, 100, box(0, 0, 100, 100), "cover", "0% 50%", 0, 0)).toEqual({
      u: 0,
      v: 0,
    })
    // Contain leaves bars above and below, and they miss the picture.
    expect(fitPoint(200, 100, box(0, 0, 100, 100), "contain", "50% 50%", 50, 10)).toBeNull()
    expect(fitPoint(200, 100, box(0, 0, 100, 100), "contain", "50% 50%", 50, 50)).toEqual({
      u: 100,
      v: 50,
    })
    expect(fitPoint(100, 100, box(0, 0, 100, 100), "fill", "", 10, 20, { x: true })).toEqual({
      u: 90,
      v: 20,
    })
  })
})

describe("reading the Slides page", () => {
  let page: HTMLElement
  let elementsFromPoint: (x: number, y: number) => Element[]

  beforeEach(() => {
    vi.stubGlobal("SVGGeometryElement", SVGElement)
    page = document.createElement("div")
    page.setAttribute("data-studio-canvas", "")
    document.body.appendChild(page)
    elementsFromPoint = () => [page]
    document.elementsFromPoint = (x, y) => elementsFromPoint(x, y)
  })
  afterEach(() => {
    page.remove()
    vi.unstubAllGlobals()
  })

  const show = (elements: SlideElement[], master: SlideElement[] = []) =>
    usePresentationStore.setState({
      draft: {
        slides: [{ id: "a", background: { type: "solid", color: "#123456" }, elements }],
        master: { background: { type: "solid", color: "#000000" }, elements: master },
      },
      masterMode: false,
      activeSlideId: "a",
    } as never)

  it("reads a master item, though it ignores the mouse", () => {
    show([], [{ id: "m1", type: "text", rotation: 0 } as SlideElement])
    const wrap = document.createElement("div")
    wrap.dataset.masterEid = "m1"
    wrap.style.pointerEvents = "none"
    const run = document.createElement("span")
    run.style.color = "rgb(10, 20, 30)"
    wrap.appendChild(run)
    page.appendChild(wrap)
    // The browser only reports it while it takes the mouse.
    elementsFromPoint = () => (wrap.style.pointerEvents === "auto" ? [run, wrap, page] : [page])

    expect(sampleSlide(5, 5)).toBe("#0a141e")
    expect(wrap.style.pointerEvents).toBe("none")
  })

  it("reads a turned shape's gradient where it was clicked", () => {
    // Black at the left end to white at the right, on a 200 by 100 shape
    // turned a quarter, so its right end now points down.
    const shape = {
      id: "s1",
      type: "shape",
      rotation: 90,
      fillType: "gradient",
      fillGradient: {
        type: "linear",
        angle: 90,
        stops: [
          { color: "#000000", position: 0 },
          { color: "#ffffff", position: 100 },
        ],
      },
    } as unknown as SlideElement
    show([shape])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "s1"
    wrap.style.transform = "translate(0px, 0px) rotate(90deg)"
    const path = document.createElementNS(SVG, "rect")
    path.setAttribute("style", "fill: url(#g)")
    wrap.appendChild(path)
    page.appendChild(wrap)
    wrap.getBoundingClientRect = () =>
      wrap.style.transform.includes("rotate(0deg)") ? box(0, 0, 200, 100) : box(50, -50, 100, 200)
    elementsFromPoint = () => [path, wrap, page]

    // (100, 140) on screen is 90 along the shape's own length from its centre.
    expect(sampleSlide(100, 140)).toBe("#f2f2f2")
    expect(wrap.style.transform).toBe("translate(0px, 0px) rotate(90deg)")
  })

  it("stops at a photo it can't read instead of giving the colour behind it", () => {
    show([
      {
        id: "p1",
        type: "image",
        rotation: 0,
        src: "https://example.com/a.png",
        fit: "cover",
      } as SlideElement,
    ])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "p1"
    const img = document.createElement("img")
    wrap.appendChild(img)
    page.appendChild(wrap)
    elementsFromPoint = () => [img, wrap, page]
    // jsdom never loads the picture, which is how one still loading looks.
    expect(sampleSlide(5, 5)).toBe(false)
  })

  it("falls back to the background where nothing is drawn", () => {
    show([])
    expect(sampleSlide(5, 5)).toBe("#123456")
  })
})
