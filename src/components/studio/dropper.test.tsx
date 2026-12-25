// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { SlideGradient } from "@/types/presentation"
import {
  cssColour,
  gradientHexAt,
  pictureHexAt,
  setSlideSampler,
  stopReadingVideo,
  videoHexAt,
} from "./dropper"
import { ColourPicker } from "./colour-picker"
import { editorGradient, themeGradient } from "./theme/actions"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const blackToWhite = (type: SlideGradient["type"], angle: number): SlideGradient => ({
  type,
  angle,
  stops: [
    { color: "#000000", position: 0 },
    { color: "#ffffff", position: 100 },
  ],
})

describe("reading colours", () => {
  it("reads the browser's rgb and leaves out what can't be seen", () => {
    expect(cssColour("rgb(255, 59, 48)")).toEqual({ hex: "#ff3b30", alpha: 1 })
    expect(cssColour("rgba(56, 214, 255, 0.5)")).toEqual({ hex: "#38d6ff", alpha: 0.5 })
    expect(cssColour("rgb(1 2 3 / 50%)")).toEqual({ hex: "#010203", alpha: 0.5 })
    expect(cssColour("rgba(0, 0, 0, 0)")).toBeNull()
    expect(cssColour("none")).toBeNull()
  })

  it("reads a linear gradient the way CSS draws it", () => {
    // 180deg runs top to bottom.
    const down = blackToWhite("linear", 180)
    expect(gradientHexAt(down, 50, 0, 100, 60, 0)).toBe("#000000")
    expect(gradientHexAt(down, 50, 60, 100, 60, 0)).toBe("#ffffff")
    // 90deg runs left to right, whatever the height.
    const across = blackToWhite("linear", 90)
    expect(gradientHexAt(across, 0, 10, 100, 60, 0)).toBe("#000000")
    expect(gradientHexAt(across, 100, 50, 100, 60, 0)).toBe("#ffffff")
    expect(gradientHexAt(across, 50, 30, 100, 60, 0)).toBe("#808080")
  })

  it("reads a circle out to the radius it is given", () => {
    const g: SlideGradient = { ...blackToWhite("radial", 0), shape: "circle" }
    expect(gradientHexAt(g, 50, 50, 100, 100, 50)).toBe("#000000")
    expect(gradientHexAt(g, 100, 50, 100, 100, 50)).toBe("#ffffff")
  })

  it("turns a theme's angle into the editor's and back", () => {
    // The theme canvas turns from the right, the editor from the top.
    const down = { type: "linear" as const, angle: 90, stops: blackToWhite("linear", 0).stops }
    expect(editorGradient(down).angle).toBe(180)
    expect(themeGradient(editorGradient(down))).toEqual(down)
    expect(themeGradient(blackToWhite("linear", 0)).angle).toBe(-90)
  })

  it("keeps an editor angle of 360 instead of folding it to 0", () => {
    const full = blackToWhite("linear", 360)
    expect(editorGradient(themeGradient(full)).angle).toBe(360)
    expect(editorGradient(themeGradient(blackToWhite("linear", 0))).angle).toBe(0)
    // Older themes can hold any angle; they still land between 0 and 360.
    expect(editorGradient({ ...full, angle: 300 }).angle).toBe(30)
    expect(editorGradient({ ...full, angle: -200 }).angle).toBe(250)
  })
})

describe("reading a picture", () => {
  const RealImage = globalThis.Image
  afterEach(() => {
    globalThis.Image = RealImage
  })

  it("asks for a copy it may read, and has its colour once that has loaded", () => {
    const asked: HTMLCanvasElement[] = []
    // A green picture that hasn't loaded yet; jsdom loads none itself.
    globalThis.Image = class {
      constructor() {
        const el = document.createElement("canvas")
        el.width = el.height = 8
        const g = el.getContext("2d")!
        g.fillStyle = "#00ff00"
        g.fillRect(0, 0, 8, 8)
        asked.push(el)
        return el
      }
    } as unknown as typeof Image
    const box = { left: 0, top: 0, width: 80, height: 80 }
    const read = () => pictureHexAt("asset://localhost/green.png", box, "fill", 40, 40)
    expect(read()).toBe(false)
    expect(asked[0]).toMatchObject({
      src: "asset://localhost/green.png",
      crossOrigin: "anonymous",
    })
    Object.assign(asked[0]!, { complete: true, naturalWidth: 8, naturalHeight: 8 })
    expect(read()).toBe("#00ff00")
    // The copy is kept, so moving the loupe loads nothing again.
    expect(asked).toHaveLength(1)
  })
})

describe("Pick from slide", () => {
  let root: Root
  let host: HTMLElement
  let stop: () => void = () => {}

  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    stop()
    act(() => root.unmount())
    host.remove()
  })

  const pickButton = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Pick from slide")
  const overlay = () => document.querySelector<HTMLElement>("[data-dropper]")
  const press = (target: Element, button = 0) =>
    act(() => {
      target.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button, clientX: 5 }),
      )
    })

  it("hides the button when nothing on show can be read", () => {
    act(() =>
      root.render(<ColourPicker value="#000000" onChange={() => {}} documentColours={[]} />),
    )
    expect(pickButton()).toBeUndefined()
  })

  it("reads the slide, and says so on a miss", () => {
    const sample = vi.fn((x: number) => (x > 0 ? "#38d6ff" : null))
    stop = setSlideSampler(sample)
    const onChange = vi.fn()
    act(() =>
      root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
    )
    act(() => pickButton()!.click())
    expect(overlay()).not.toBeNull()
    expect(pickButton()!.getAttribute("aria-pressed")).toBe("true")

    sample.mockReturnValueOnce(null)
    press(overlay()!)
    expect(onChange).not.toHaveBeenCalled()
    expect(overlay()!.textContent).toContain("There's no colour to pick there")

    press(overlay()!)
    expect(onChange).toHaveBeenCalledWith("#38d6ff", "once")
    expect(overlay()).toBeNull()
  })

  it("stops without picking on a click off the slide, such as on the island", () => {
    const sample = vi.fn(() => "#38d6ff")
    stop = setSlideSampler(sample)
    const stage = document.createElement("div")
    stage.setAttribute("data-pick-stage", "")
    const card = document.createElement("button")
    document.body.append(stage, card)
    let under: Element = card
    document.elementsFromPoint = () => [overlay()!, under]
    try {
      const onChange = vi.fn()
      act(() =>
        root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
      )
      act(() => pickButton()!.click())
      press(overlay()!)
      expect(onChange).not.toHaveBeenCalled()
      expect(sample).not.toHaveBeenCalled()
      expect(overlay()).toBeNull()
      // Over the slide, it picks.
      under = stage
      act(() => pickButton()!.click())
      press(overlay()!)
      expect(onChange).toHaveBeenCalledWith("#38d6ff", "once")
    } finally {
      delete (document as Partial<Document>).elementsFromPoint
      stage.remove()
      card.remove()
    }
  })

  it("reads the slide even where the webview has an EyeDropper", () => {
    // WebView2 has one, but it cancels as soon as it opens.
    const open = vi.fn(() => Promise.reject(new DOMException("canceled", "AbortError")))
    vi.stubGlobal(
      "EyeDropper",
      class {
        open = open
      },
    )
    try {
      stop = setSlideSampler(() => "#38d6ff")
      const onChange = vi.fn()
      act(() =>
        root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
      )
      act(() => pickButton()!.click())
      expect(open).not.toHaveBeenCalled()
      press(overlay()!)
      expect(onChange).toHaveBeenCalledWith("#38d6ff", "once")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("says so when the colour there can't be read", () => {
    vi.useFakeTimers()
    try {
      stop = setSlideSampler(() => false)
      const onChange = vi.fn()
      act(() =>
        root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
      )
      act(() => pickButton()!.click())
      press(overlay()!)
      // It waits a moment in case the picture is still loading.
      expect(overlay()!.textContent).not.toContain("can't read")
      act(() => vi.advanceTimersByTime(2000))
      expect(overlay()!.textContent).not.toContain("can't read")
      act(() => vi.advanceTimersByTime(1500))
      expect(onChange).not.toHaveBeenCalled()
      expect(overlay()!.textContent).toContain(
        "Hark can't read the colour of that picture or video",
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it("picks a picture's colour once its copy has loaded", () => {
    vi.useFakeTimers()
    try {
      const sample = vi.fn<() => string | false>(() => false)
      stop = setSlideSampler(sample)
      const onChange = vi.fn()
      act(() =>
        root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
      )
      act(() => pickButton()!.click())
      press(overlay()!)
      act(() => vi.advanceTimersByTime(300))
      expect(onChange).not.toHaveBeenCalled()
      sample.mockReturnValue("#00c000")
      act(() => vi.advanceTimersByTime(100))
      expect(onChange).toHaveBeenCalledWith("#00c000", "once")
      expect(overlay()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads a video through a copy in the page, and takes it out when done", () => {
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    const shown = document.createElement("video")
    shown.src = "http://127.0.0.1:1/clip.ogv"
    // jsdom has no frames, which is how a copy still loading looks.
    expect(videoHexAt(shown, 0, 0)).toBe(false)
    const copy = [...document.querySelectorAll("video")].find((v) => v !== shown)
    expect(copy?.isConnected).toBe(true)
    expect(copy?.crossOrigin).toBe("anonymous")
    expect(copy?.style.opacity).toBe("0")
    stopReadingVideo()
    expect(copy?.isConnected).toBe(false)
    vi.restoreAllMocks()
  })

  it("keeps a copy of each of two videos read in turn", () => {
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    const front = document.createElement("video")
    front.src = "http://127.0.0.1:1/front.ogv"
    const back = document.createElement("video")
    back.src = "http://127.0.0.1:1/back.ogv"
    videoHexAt(front, 0, 0)
    videoHexAt(back, 0, 0)
    const copies = [...document.querySelectorAll("video")]
    expect(copies).toHaveLength(2)
    // Reading the first again uses the copy it already has.
    videoHexAt(front, 0, 0)
    expect([...document.querySelectorAll("video")]).toEqual(copies)
    stopReadingVideo()
    expect(document.querySelectorAll("video")).toHaveLength(0)
    vi.restoreAllMocks()
  })

  it("stops on Esc without picking", () => {
    stop = setSlideSampler(() => "#38d6ff")
    const onChange = vi.fn()
    act(() =>
      root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
    )
    act(() => pickButton()!.click())
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(overlay()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })
})
