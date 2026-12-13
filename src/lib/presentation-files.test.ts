import { describe, it, expect, vi, beforeEach } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { exportPresentation, parseHarkpresBytes } from "@/lib/presentation-files"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ readFile: vi.fn(), writeTextFile: vi.fn() }))
import type { Presentation } from "@/types"

function sampleDeck(): Presentation {
  return {
    id: "original-id",
    title: "Shared Deck",
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#000", gradient: null, image: null },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides: [
      {
        id: "s1",
        background: { type: "solid", color: "#111", gradient: null, image: null },
        elements: [],
      },
    ],
    source: { kind: "pptx", path: "C:/local/source.pptx", slidePaths: [], renderedAt: 123 },
    createdAt: 1,
    updatedAt: 2,
  }
}

function bytesOf(deck: Presentation): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(deck))
}

describe("parseHarkpresBytes", () => {
  beforeEach(() => vi.mocked(invoke).mockReset())

  it("adopts a deck with a fresh id and strips the non-portable source", async () => {
    const deck = sampleDeck()
    const parsed = await parseHarkpresBytes(bytesOf(deck))

    expect(parsed.id).not.toBe(deck.id)
    expect(parsed.source).toBeUndefined()
    expect(parsed.title).toBe("Shared Deck")
    expect(parsed.slides).toHaveLength(1)
    expect(parsed.slides[0].id).toBe("s1")
    expect(parsed.createdAt).toBe(parsed.updatedAt)
  })

  it("throws on a file missing required fields", async () => {
    const bad = new TextEncoder().encode(JSON.stringify({ title: "no slides" }))
    await expect(parseHarkpresBytes(bad)).rejects.toThrow()
  })

  it("stores embedded pictures as deck-media files and keeps refs in the deck", async () => {
    const deck = sampleDeck()
    const url = "data:image/png;base64,AAAA"
    deck.slides[0].background = {
      type: "image",
      color: "#000",
      gradient: null,
      image: { src: url, fit: "cover" },
    }
    vi.mocked(invoke).mockResolvedValue(["deck-media/0123456789abcdef.png"])
    const parsed = await parseHarkpresBytes(bytesOf(deck))
    expect(invoke).toHaveBeenCalledWith("media_from_data_urls", { urls: [url] })
    expect(parsed.slides[0].background.image?.src).toBe("deck-media/0123456789abcdef.png")
    expect(JSON.stringify(parsed)).not.toContain("base64")
  })

  it("keeps a data URL the backend could not store", async () => {
    const deck = sampleDeck()
    const url = "data:image/png;base64,AAAA"
    deck.slides[0].background.image = { src: url, fit: "cover" }
    vi.mocked(invoke).mockResolvedValue([null])
    const parsed = await parseHarkpresBytes(bytesOf(deck))
    expect(parsed.slides[0].background.image?.src).toBe(url)
  })
})

describe("exportPresentation", () => {
  beforeEach(() => vi.mocked(invoke).mockReset())

  it("puts stored pictures back into the file as data URLs", async () => {
    const deck = sampleDeck()
    deck.slides[0].background.image = { src: "deck-media/0123456789abcdef.png", fit: "cover" }
    vi.mocked(save).mockResolvedValue("/tmp/out.harkpres")
    vi.mocked(invoke).mockImplementation((async (cmd: string, args: { refs: string[] }) =>
      cmd === "media_inline"
        ? args.refs.map(() => "data:image/png;base64,AAAA")
        : undefined) as never)

    expect(await exportPresentation(deck)).toBe(true)

    const text = vi.mocked(writeTextFile).mock.calls[0][1] as string
    expect(text).toContain("data:image/png;base64,AAAA")
    expect(text).not.toContain("deck-media/")
  })
})
