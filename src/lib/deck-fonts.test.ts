// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { invoke } from "@tauri-apps/api/core"

// Loaded again for each test: it remembers the faces it has added.
let loadDeckFonts: typeof import("@/lib/deck-fonts").loadDeckFonts

const made: { family: string; source: string; desc: FontFaceDescriptors }[] = []
const added: unknown[] = []

beforeEach(async () => {
  vi.resetModules()
  ;({ loadDeckFonts } = await import("@/lib/deck-fonts"))
  made.length = 0
  added.length = 0
  class FakeFace {
    family: string
    constructor(family: string, source: string, desc: FontFaceDescriptors) {
      this.family = family
      made.push({ family, source, desc })
    }
    load() {
      return Promise.resolve(this)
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
})
