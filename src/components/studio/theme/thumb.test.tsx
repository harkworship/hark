// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { BroadcastTheme } from "@/types/broadcast"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { LiveThumb } from "./thumb"
import { SAMPLES } from "./samples"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** A stand-in for document.fonts. Each face loads when the test lets it. */
function fakeFonts() {
  const waiting = new Map<string, () => void>()
  const fonts = {
    check: () => false,
    load: vi.fn(
      (f: string) =>
        new Promise<unknown[]>((r) => {
          waiting.set(f, () => r([]))
        }),
    ),
  }
  Object.defineProperty(document, "fonts", { value: fonts, configurable: true })
  return {
    fonts,
    arrive: (f: string) => waiting.get(f)?.(),
    arriveAll: () => waiting.forEach((r) => r()),
  }
}

async function frames(n = 2) {
  for (let i = 0; i < n; i++)
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Reflect.deleteProperty(document, "fonts")
  vi.restoreAllMocks()
})

describe("LiveThumb", () => {
  it("loads a face the theme starts to use, and draws again when it lands", async () => {
    const { fonts, arrive, arriveAll } = fakeFonts()
    // A family no other test loads, so the shared font requests start empty.
    const base = BUILTIN_THEMES[0]
    let theme: BroadcastTheme = {
      ...base,
      verseText: { ...base.verseText, fontFamily: "Thumb Test Serif", fontWeight: 400 },
    }
    let notify = () => {}
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
    act(() =>
      root.render(
        <LiveThumb
          verse={SAMPLES[0].verse}
          width={160}
          current={() => theme}
          subscribe={(onChange) => {
            notify = onChange
            return () => {}
          }}
        />,
      ),
    )
    const upright = '400 40px "Thumb Test Serif"'
    expect(fonts.load).toHaveBeenCalledWith(upright)
    await act(async () => {
      arriveAll()
      await Promise.resolve()
    })
    await frames()

    // Italic turns on: the next draw asks for the italic face.
    theme = { ...theme, verseText: { ...theme.verseText, fontStyle: "italic" } }
    act(() => notify())
    await frames()
    const italic = 'italic 400 40px "Thumb Test Serif"'
    expect(fonts.load).toHaveBeenCalledWith(italic)

    // Once it lands the thumb draws again with it.
    const draws = getContext.mock.calls.length
    await act(async () => {
      arrive(italic)
      await Promise.resolve()
    })
    await frames()
    expect(getContext.mock.calls.length).toBeGreaterThan(draws)

    // A heavier weight is a new face too.
    theme = { ...theme, verseText: { ...theme.verseText, fontWeight: 700 } }
    act(() => notify())
    await frames()
    expect(fonts.load).toHaveBeenCalledWith('italic 700 40px "Thumb Test Serif"')

    // A change that keeps the faces asks for nothing new.
    const asked = fonts.load.mock.calls.length
    theme = { ...theme, verseText: { ...theme.verseText, color: "#ffeeaa" } }
    act(() => notify())
    await frames()
    expect(fonts.load.mock.calls.length).toBe(asked)
  })
})
