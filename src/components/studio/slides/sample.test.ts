// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { setMediaRoot } from "@/lib/media-ref"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideElement } from "@/types/presentation"
import * as dropper from "../dropper"
import { sampleSlide } from "./sample"
import { studioUi } from "./studio-ui"

const SVG = "http://www.w3.org/2000/svg"
const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

describe("where a point lands on a picture", () => {
  it("follows cover, contain, position and a flip", () => {
    // A 200 by 100 picture covering a 100 by 100 box loses 50 on each side.
    expect(dropper.fitPoint(200, 100, box(0, 0, 100, 100), "cover", "50% 50%", 0, 0)).toEqual({
      u: 50,
      v: 0,
    })
    // Pushed to the left, the picture's left edge shows.
    expect(dropper.fitPoint(200, 100, box(0, 0, 100, 100), "cover", "0% 50%", 0, 0)).toEqual({
      u: 0,
      v: 0,
    })
    // Contain leaves bars above and below, and they miss the picture.
    expect(dropper.fitPoint(200, 100, box(0, 0, 100, 100), "contain", "50% 50%", 50, 10)).toBeNull()
    expect(dropper.fitPoint(200, 100, box(0, 0, 100, 100), "contain", "50% 50%", 50, 50)).toEqual({
      u: 100,
      v: 50,
    })
    expect(
      dropper.fitPoint(100, 100, box(0, 0, 100, 100), "fill", "", 10, 20, { x: true }),
    ).toEqual({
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
    // jsdom lays nothing out, so every line of words sits at the top left.
    Range.prototype.getClientRects = () =>
      [{ left: 0, top: 0, right: 10, bottom: 10 }] as unknown as DOMRectList
  })
  afterEach(() => {
    page.remove()
    delete (Range.prototype as Partial<Range>).getClientRects
    vi.unstubAllGlobals()
    studioUi.set({ templatePreview: null, editingTextId: null })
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
    run.textContent = "Words"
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

  const textBox = (attr: string, id: string, colour: string) => {
    const wrap = document.createElement("div")
    wrap.setAttribute(attr, id)
    const run = document.createElement("span")
    run.style.color = colour
    run.textContent = "Words"
    wrap.appendChild(run)
    return { wrap, run }
  }

  it("mixes a see-through item with what's behind it", () => {
    // White words at half strength over the #123456 background.
    show([{ id: "t1", type: "text", rotation: 0, opacity: 0.5 } as SlideElement])
    const { wrap, run } = textBox("data-eid", "t1", "rgb(255, 255, 255)")
    page.appendChild(wrap)
    elementsFromPoint = () => [run, wrap, page]
    expect(sampleSlide(5, 5)).toBe("#899aab")
  })

  it("mixes a see-through colour over the item under it", () => {
    // A black run at 50% over a white run in another box.
    show([
      { id: "top", type: "text", rotation: 0, opacity: 1 } as SlideElement,
      { id: "low", type: "text", rotation: 0, opacity: 1 } as SlideElement,
    ])
    const top = textBox("data-eid", "top", "rgba(0, 0, 0, 0.5)")
    const low = textBox("data-eid", "low", "rgb(255, 255, 255)")
    page.append(low.wrap, top.wrap)
    elementsFromPoint = () => [top.run, top.wrap, low.run, low.wrap, page]
    expect(sampleSlide(5, 5)).toBe("#808080")
  })

  it("reads a text box while it's being typed in", () => {
    show([{ id: "t1", type: "text", rotation: 0, opacity: 0.5 } as SlideElement])
    studioUi.set({ editingTextId: "t1" })
    // The box is hidden while its editor draws the words at full strength.
    const editor = document.createElement("div")
    editor.setAttribute("data-studio-text-editor", "")
    const run = document.createElement("span")
    run.style.color = "rgb(200, 0, 0)"
    run.textContent = "Words"
    editor.appendChild(run)
    page.appendChild(editor)
    elementsFromPoint = () => [run, editor, page]
    expect(sampleSlide(5, 5)).toBe("#c80000")
  })

  it("reads a template on trial, not the slide under it", () => {
    show([{ id: "t1", type: "text", rotation: 0, opacity: 1 } as SlideElement])
    studioUi.set({
      templatePreview: {
        slideId: "a",
        name: "Test",
        content: {
          background: { type: "solid", color: "#abcdef" },
          elements: [{ id: "v1", type: "text", rotation: 0, opacity: 1 } as SlideElement],
        },
      },
    } as never)
    const under = textBox("data-eid", "t1", "rgb(1, 2, 3)")
    const trial = document.createElement("div")
    trial.setAttribute("data-template-trial", "")
    trial.style.pointerEvents = "none"
    const shown = textBox("data-view-eid", "v1", "rgb(9, 8, 7)")
    trial.appendChild(shown.wrap)
    page.append(under.wrap, trial)
    const looks = () => (trial.style.pointerEvents === "auto" ? [shown.run, shown.wrap, trial] : [])
    // Over the trial's words, then over its background, with the slide's words below both.
    elementsFromPoint = () => [...looks(), under.run, under.wrap, page]
    expect(sampleSlide(5, 5)).toBe("#090807")
    elementsFromPoint = () => [...looks().slice(2), under.run, under.wrap, page]
    expect(sampleSlide(5, 5)).toBe("#abcdef")
    expect(trial.style.pointerEvents).toBe("none")
  })

  const lineOrBox = (shape: "rect" | "line", style: string, onBorder: boolean) => {
    show([{ id: "s1", type: "shape", shape, rotation: 0, fillType: "solid" } as SlideElement])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "s1"
    const drawn = document.createElementNS(SVG, shape) as SVGGeometryElement
    drawn.setAttribute("style", style)
    Object.assign(drawn, {
      getScreenCTM: () => ({ inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) }),
      isPointInStroke: () => onBorder,
    })
    wrap.appendChild(drawn)
    page.appendChild(wrap)
    elementsFromPoint = () => [drawn, wrap, page]
  }

  it("reads a shape's border where the border is drawn, and its fill inside", () => {
    lineOrBox("rect", "fill: rgb(255, 0, 0); stroke: rgb(0, 0, 255)", true)
    expect(sampleSlide(5, 5)).toBe("#0000ff")
    page.replaceChildren()
    lineOrBox("rect", "fill: rgb(255, 0, 0); stroke: rgb(0, 0, 255)", false)
    expect(sampleSlide(5, 5)).toBe("#ff0000")
  })

  it("reads a line by its colour, not the black SVG fills it with", () => {
    lineOrBox("line", "fill: rgb(0, 0, 0); stroke: rgb(0, 200, 0)", false)
    expect(sampleSlide(5, 5)).toBe("#00c800")
  })

  it("reads an imported deck's background photo from its media folder", () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {
      convertFileSrc: (p: string) => `asset://localhost/${p}`,
    })
    setMediaRoot("/data/hark")
    const read = vi.spyOn(dropper, "pictureHexAt").mockReturnValue("#445566")
    usePresentationStore.setState({
      draft: {
        slides: [
          {
            id: "a",
            background: {
              type: "image",
              color: "#000000",
              image: { src: "deck-media/0123456789abcdef.png", fit: "cover" },
            },
            elements: [],
          },
        ],
        master: { background: { type: "solid", color: "#000000" }, elements: [] },
      },
      masterMode: false,
      activeSlideId: "a",
    } as never)
    expect(sampleSlide(5, 5)).toBe("#445566")
    expect(read.mock.calls[0][0]).not.toBe("deck-media/0123456789abcdef.png")
    expect(read.mock.calls[0][0]).toContain("/data/hark/deck-media/0123456789abcdef.png")
    read.mockRestore()
  })

  it("mixes a half see-through photo with what's behind it", () => {
    show([{ id: "p1", type: "image", rotation: 0, src: "a.png", fit: "cover" } as SlideElement])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "p1"
    const img = document.createElement("img")
    wrap.appendChild(img)
    page.appendChild(wrap)
    elementsFromPoint = () => [img, wrap, page]
    // White at half strength over the #123456 background.
    const read = vi.spyOn(dropper, "imageHexAt").mockReturnValue("#ffffff80")
    expect(sampleSlide(5, 5)).toBe(dropper.mixHex("#ffffff", "#123456", 0x80 / 255))
    read.mockRestore()
  })

  it("shows a see-through background photo over black, as the screens do", () => {
    usePresentationStore.setState({
      draft: {
        slides: [
          {
            id: "a",
            background: { type: "image", color: "#ff0000", image: { src: "a.png", fit: "cover" } },
            elements: [],
          },
        ],
        master: { background: { type: "solid", color: "#000000" }, elements: [] },
      },
      masterMode: false,
      activeSlideId: "a",
    } as never)
    const read = vi.spyOn(dropper, "pictureHexAt").mockReturnValue("#ffffff80")
    expect(sampleSlide(5, 5)).toBe("#808080")
    read.mockRestore()
  })

  it("shows black where a background photo is clear", () => {
    usePresentationStore.setState({
      draft: {
        slides: [
          {
            id: "a",
            background: { type: "image", color: "#ff0000", image: { src: "a.png", fit: "cover" } },
            elements: [
              { id: "p1", type: "image", rotation: 0, src: "b.png", fit: "cover" } as SlideElement,
            ],
          },
        ],
        master: { background: { type: "solid", color: "#000000" }, elements: [] },
      },
      masterMode: false,
      activeSlideId: "a",
    } as never)
    const wrap = document.createElement("div")
    wrap.dataset.eid = "p1"
    const img = document.createElement("img")
    wrap.appendChild(img)
    page.appendChild(wrap)
    elementsFromPoint = () => [img, wrap, page]
    const back = vi.spyOn(dropper, "pictureHexAt").mockReturnValue(null)
    const front = vi.spyOn(dropper, "imageHexAt").mockReturnValue("#ffffff80")
    expect(sampleSlide(5, 5)).toBe("#808080")
    back.mockRestore()
    front.mockRestore()
  })

  it("looks past a photo's frame where the frame clips the photo off", () => {
    show([{ id: "p1", type: "image", rotation: 0, src: "a.png", fit: "cover" } as SlideElement])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "p1"
    const img = document.createElement("img")
    wrap.appendChild(img)
    page.appendChild(wrap)
    // A round frame's corner: the box is hit, the photo inside it isn't.
    elementsFromPoint = () => [wrap, page]
    const read = vi.spyOn(dropper, "imageHexAt").mockReturnValue("#ff0000")
    expect(sampleSlide(5, 5)).toBe("#123456")
    read.mockRestore()
  })

  it("reads a video's own frame, and looks past the box where the video isn't", () => {
    show([{ id: "v1", type: "video", rotation: 0, src: "a.mp4", fit: "cover" } as SlideElement])
    const wrap = document.createElement("div")
    wrap.dataset.eid = "v1"
    const video = document.createElement("video")
    wrap.appendChild(video)
    page.appendChild(wrap)
    const read = vi.spyOn(dropper, "videoHexAt").mockReturnValue("#a1b2c3")
    elementsFromPoint = () => [video, wrap, page]
    expect(sampleSlide(5, 5)).toBe("#a1b2c3")
    elementsFromPoint = () => [wrap, page]
    expect(sampleSlide(5, 5)).toBe("#123456")
    // One still loading can't be read, and the colour behind it would be wrong.
    read.mockReturnValue(false)
    elementsFromPoint = () => [video, wrap, page]
    expect(sampleSlide(5, 5)).toBe(false)
    read.mockRestore()
  })

  it("looks past a text box where it has no words", () => {
    show([{ id: "t1", type: "text", rotation: 0, opacity: 1 } as SlideElement])
    const { wrap, run } = textBox("data-eid", "t1", "rgb(255, 255, 255)")
    // The paragraph fills the box's width, so the browser reports it beside a short line.
    const paragraph = document.createElement("div")
    paragraph.style.color = "rgb(255, 255, 255)"
    paragraph.appendChild(run)
    wrap.appendChild(paragraph)
    page.appendChild(wrap)
    elementsFromPoint = () => [paragraph, wrap, page]
    expect(sampleSlide(40, 5)).toBe("#123456")
    elementsFromPoint = () => [run, paragraph, wrap, page]
    expect(sampleSlide(5, 5)).toBe("#ffffff")
  })

  it("shows a see-through background colour over black, as the screens do", () => {
    show([])
    usePresentationStore.setState((s) => ({
      draft: {
        ...s.draft!,
        slides: [{ ...s.draft!.slides[0], background: { type: "solid", color: "#12345680" } }],
      },
    }))
    expect(sampleSlide(5, 5)).toBe("#091a2b")
  })

  it("falls back to the background where nothing is drawn", () => {
    show([])
    expect(sampleSlide(5, 5)).toBe("#123456")
  })
})
