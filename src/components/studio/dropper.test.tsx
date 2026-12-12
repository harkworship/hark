// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { SlideGradient } from "@/types/presentation"
import { cssColourHex, gradientHexAt, setSlideSampler } from "./dropper"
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
    expect(cssColourHex("rgb(255, 59, 48)")).toBe("#ff3b30")
    expect(cssColourHex("rgba(56, 214, 255, 0.5)")).toBe("#38d6ff")
    expect(cssColourHex("rgb(1 2 3 / 50%)")).toBe("#010203")
    expect(cssColourHex("rgba(0, 0, 0, 0)")).toBeNull()
    expect(cssColourHex("none")).toBeNull()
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
    expect(themeGradient(blackToWhite("linear", 0)).angle).toBe(270)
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

  it("reads the slide where there is no eyedropper, and says so on a miss", () => {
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
    expect(onChange).toHaveBeenCalledWith("#38d6ff", true)
    expect(overlay()).toBeNull()
  })

  it("says so when the colour there can't be read", () => {
    stop = setSlideSampler(() => false)
    const onChange = vi.fn()
    act(() =>
      root.render(<ColourPicker value="#000000" onChange={onChange} documentColours={[]} />),
    )
    act(() => pickButton()!.click())
    press(overlay()!)
    expect(onChange).not.toHaveBeenCalled()
    expect(overlay()!.textContent).toContain("Hark can't read the colour of that picture or video")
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
