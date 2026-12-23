// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { BroadcastTheme } from "@/types/broadcast"
import { drawBackground } from "./shapes"

/** Photos read back for a copy, and what the copy was given. */
let reads: number
let put: number[][]
let readable: boolean

beforeEach(() => {
  reads = 0
  put = []
  readable = true
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    return {
      drawImage: () => {},
      getImageData: () => {
        reads++
        if (!readable) throw new DOMException("tainted", "SecurityError")
        return { data: Uint8ClampedArray.from([100, 100, 100, 255]) }
      },
      putImageData: (d: ImageData) => put.push([...d.data]),
    } as unknown as RenderingContext
  } as never)
})
afterEach(() => vi.restoreAllMocks())

let photos = 0

/** A theme with a 4000 x 3000 photo of its own, and the photo. */
function photoTheme(brightness: number) {
  const url = `asset://localhost/${photos++}.jpg`
  const img = document.createElement("img")
  Object.defineProperties(img, {
    complete: { value: true },
    naturalWidth: { value: 4000 },
    naturalHeight: { value: 3000 },
  })
  const base = BUILTIN_THEMES[0]!
  const theme = {
    ...base,
    background: {
      ...base.background,
      type: "image",
      image: { url, blur: 0, brightness, fit: "cover", tint: "", tintOpacity: 0 },
    },
  } as unknown as BroadcastTheme
  return { theme, img, cache: new Map([[url, img]]) }
}

/** A stand-in canvas that keeps what is drawn on it. */
function canvas(extra: object = {}) {
  const drawn: unknown[] = []
  const ctx = {
    save: () => {},
    restore: () => {},
    fillRect: () => {},
    beginPath: () => {},
    rect: () => {},
    clip: () => {},
    clearRect: () => {},
    getTransform: () => ({ a: 1 }),
    drawImage: (what: unknown) => drawn.push(what),
    ...extra,
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn }
}

describe("a photo with a filter", () => {
  it("is drawn from a filtered copy where the canvas has no filter, made once", () => {
    const { theme, img, cache } = photoTheme(50)
    const { ctx, drawn } = canvas()
    drawBackground(ctx, theme, cache, 1)
    expect(drawn[0]).toBeInstanceOf(HTMLCanvasElement)
    expect(put).toEqual([[50, 50, 50, 255]])
    // Sliding the photo along needs no new copy.
    drawBackground(
      ctx,
      { ...theme, background: { ...theme.background, focus: { x: 0, y: 0 } } },
      cache,
      1,
    )
    expect(drawn[1]).toBe(drawn[0])
    expect(reads).toBe(1)
    expect(drawn).not.toContain(img)
    expect("filter" in ctx).toBe(false)
  })

  it("uses the canvas's own filter where there is one", () => {
    const { theme, img, cache } = photoTheme(50)
    const { ctx, drawn } = canvas({ filter: "none" })
    drawBackground(ctx, theme, cache, 1)
    expect(ctx.filter).toBe("brightness(0.5)")
    expect(drawn).toEqual([img])
    expect(reads).toBe(0)
  })

  it("is drawn as it is when its pixels can't be read, and asked for once", () => {
    readable = false
    const { theme, img, cache } = photoTheme(50)
    const { ctx, drawn } = canvas()
    drawBackground(ctx, theme, cache, 1)
    drawBackground(ctx, theme, cache, 1)
    expect(drawn).toEqual([img, img])
    expect(reads).toBe(1)
  })

  it("keeps copies no bigger than the screen, and lets go of old ones", () => {
    const { ctx, drawn } = canvas()
    for (let i = 0; i < 6; i++) {
      const { theme, cache } = photoTheme(50)
      drawBackground(ctx, theme, cache, 1)
    }
    const sizes = (drawn as HTMLCanvasElement[]).map((c) => c.width * c.height)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1920 * 1440)
    expect(sizes.at(-1)).toBeGreaterThan(0)
    expect(sizes.reduce((a, b) => a + b)).toBeLessThanOrEqual(6_000_000)
  })
})
