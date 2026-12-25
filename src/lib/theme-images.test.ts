// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { BroadcastTheme } from "@/types/broadcast"
import { ensureThemeImages, RETRY_MS } from "./theme-images"

const URL = "asset://localhost/drive/hills.jpg"
const theme = {
  ...BUILTIN_THEMES[0],
  background: { ...BUILTIN_THEMES[0].background, type: "image", image: { url: URL } },
} as BroadcastTheme

/** Every picture asked for, in order. */
let asked: HTMLImageElement[]

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  vi.stubGlobal("Image", function () {
    const img = document.createElement("img")
    Object.defineProperty(img, "complete", { configurable: true, value: false })
    asked.push(img)
    return img
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const finish = (img: HTMLImageElement, width: number) => {
  Object.defineProperty(img, "complete", { value: true })
  Object.defineProperty(img, "naturalWidth", { value: width })
  img.dispatchEvent(new Event(width ? "load" : "error"))
}

it("tries a picture that failed again after a while, not on every draw", () => {
  const cache = new Map<string, HTMLImageElement>()
  // As the screens do it: a picture that comes or fails draws again.
  const draw = vi.fn(() => void ensureThemeImages(theme, cache, draw))
  draw()
  finish(asked[0], 0)
  expect(draw).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(RETRY_MS - 1)
  draw()
  expect(asked).toHaveLength(1)

  // The drive is back.
  vi.advanceTimersByTime(1)
  draw()
  expect(asked).toHaveLength(2)
  finish(asked[1], 1920)
  expect(ensureThemeImages(theme, cache)).toBe(true)
  vi.advanceTimersByTime(RETRY_MS)
  draw()
  expect(asked).toHaveLength(2)
})

it("asks to read Hark's own photos where the canvas has no filter of its own", () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {})
  ensureThemeImages(theme, new Map())
  expect(asked[0].crossOrigin).toBe("anonymous")

  vi.stubGlobal(
    "CanvasRenderingContext2D",
    class {
      get filter() {
        return "none"
      }
    },
  )
  ensureThemeImages(theme, new Map())
  expect(asked[1].crossOrigin).toBeNull()
})
