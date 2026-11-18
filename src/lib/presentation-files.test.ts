import { describe, it, expect } from "vitest"
import { parseHarkpresBytes } from "@/lib/presentation-files"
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
  it("adopts a deck with a fresh id and strips the non-portable source", () => {
    const deck = sampleDeck()
    const parsed = parseHarkpresBytes(bytesOf(deck))

    expect(parsed.id).not.toBe(deck.id)
    expect(parsed.source).toBeUndefined()
    expect(parsed.title).toBe("Shared Deck")
    expect(parsed.slides).toHaveLength(1)
    expect(parsed.slides[0].id).toBe("s1")
    expect(parsed.createdAt).toBe(parsed.updatedAt)
  })

  it("throws on a file missing required fields", () => {
    const bad = new TextEncoder().encode(JSON.stringify({ title: "no slides" }))
    expect(() => parseHarkpresBytes(bad)).toThrow()
  })
})
