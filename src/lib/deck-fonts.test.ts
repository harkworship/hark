// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { invoke } from "@tauri-apps/api/core"
import { RETRY_MS } from "@/lib/deck-fonts"

// Loaded again for each test: it remembers the faces it has added.
let loadDeckFonts: typeof import("@/lib/deck-fonts").loadDeckFonts

const made: { family: string; source: string; desc: FontFaceDescriptors }[] = []
const added: unknown[] = []
/** How many of the next loads fail. */
let failures = 0

beforeEach(async () => {
  vi.resetModules()
  ;({ loadDeckFonts } = await import("@/lib/deck-fonts"))
  made.length = 0
  added.length = 0
  failures = 0
  class FakeFace {
    family: string
    constructor(family: string, source: string, desc: FontFaceDescriptors) {
      this.family = family
      made.push({ family, source, desc })
    }
    load() {
      return failures-- > 0 ? Promise.reject(new Error("locked")) : Promise.resolve(this)
    }
  }
  vi.stubGlobal("FontFace", FakeFace)
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { add: (f: unknown) => added.push(f), delete: vi.fn() },
  })
})

describe("deck fonts", () => {
  it("adds one FontFace per face, with its weight and style, once", async () => {
    vi.mocked(invoke).mockResolvedValue([
      { family: "Gotham", weight: 400, style: "normal", path: "/d/fonts/a.ttf" },
      { family: "Gotham", weight: 700, style: "italic", path: "/d/fonts/b.ttf" },
    ])
    await loadDeckFonts()
    expect(made).toHaveLength(2)
    expect(made[0].source).toBe('url("asset://localhost/%2Fd%2Ffonts%2Fa.ttf")')
    expect(made[1].desc).toEqual({ weight: "700", style: "italic" })
    expect(added).toHaveLength(2)

    await loadDeckFonts()
    expect(added).toHaveLength(2)
  })

  it("picks up a face added later", async () => {
    const gotham = { family: "Gotham", weight: 400, style: "normal", path: "/d/fonts/a.ttf" }
    const brandon = { family: "Brandon", weight: 400, style: "normal", path: "/d/fonts/c.otf" }
    vi.mocked(invoke).mockResolvedValue([gotham])
    await loadDeckFonts()
    vi.mocked(invoke).mockResolvedValue([gotham, brandon])
    await loadDeckFonts()
    expect(made.map((m) => m.family)).toEqual(["Gotham", "Brandon"])
  })

  it("tries a face that wouldn't load again, then leaves it to the next load", async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(invoke).mockResolvedValue([
      { family: "Lato", weight: 400, style: "normal", path: "/d/fonts/l.ttf" },
    ])
    failures = 1
    await loadDeckFonts()
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(made).toHaveLength(2)
    expect(logged).not.toHaveBeenCalled()

    vi.mocked(invoke).mockResolvedValue([
      { family: "Lora", weight: 400, style: "normal", path: "/d/fonts/m.ttf" },
    ])
    made.length = 0
    failures = 100
    await loadDeckFonts()
    await vi.advanceTimersByTimeAsync(RETRY_MS * 20)
    expect(made).toHaveLength(3)
    expect(logged).toHaveBeenCalledTimes(1)

    failures = 0
    await loadDeckFonts()
    expect(made).toHaveLength(4)
    await loadDeckFonts()
    expect(made).toHaveLength(4)
    vi.useRealTimers()
    logged.mockRestore()
  })

  it("names each font that never loaded once, however many of its faces failed", async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const onMissing = vi.fn()
    const face = (family: string, weight: number) => ({
      family,
      weight,
      style: "normal",
      path: `/d/fonts/${family}-${weight}.ttf`,
    })
    const settle = () => vi.advanceTimersByTimeAsync(RETRY_MS * 20)

    vi.mocked(invoke).mockResolvedValue([face("Lora", 400), face("Lora", 700), face("Lato", 400)])
    failures = 100
    await loadDeckFonts(onMissing)
    expect(onMissing).not.toHaveBeenCalled()
    await settle()
    expect(onMissing.mock.calls).toEqual([[["Lora", "Lato"]]])

    // An import later tries them all again and brings one more.
    vi.mocked(invoke).mockResolvedValue([face("Lora", 400), face("Lato", 400), face("Gotham", 400)])
    await loadDeckFonts(onMissing)
    await settle()
    expect(onMissing.mock.calls.slice(1)).toEqual([[["Gotham"]]])
    vi.useRealTimers()
    logged.mockRestore()
  })
})
