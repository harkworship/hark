import { describe, expect, it } from "vitest"
import {
  bilingualRenderData,
  pairSections,
  sectionToRenderData,
  type HymnDisplayMode,
} from "./hymn-pairing"
import type { SongSection, SongSummary } from "@/types/song"

function sec(
  kind: SongSection["kind"],
  label: string,
  text = label,
  position = 0,
): SongSection {
  return { position, label, kind, text }
}

const SONG: SongSummary = {
  id: 1,
  number: 42,
  title: "Amazing Grace",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
}

describe("pairSections", () => {
  it("pairs equal V/C/V/C decks by bucket ordinal", () => {
    const primary = [
      sec("verse", "Verse 1", "en v1"),
      sec("chorus", "Chorus", "en c"),
      sec("verse", "Verse 2", "en v2"),
      sec("chorus", "Chorus", "en c2"),
    ]
    const sibling = [
      sec("verse", "Erzo 1", "tw v1"),
      sec("chorus", "Refrain", "tw c"),
      sec("verse", "Erzo 2", "tw v2"),
      sec("chorus", "Refrain", "tw c2"),
    ]
    const result = pairSections(primary, sibling)
    expect(result.map((r) => r.paired?.text)).toEqual([
      "tw v1",
      "tw c",
      "tw v2",
      "tw c2",
    ])
  })

  it("treats chorus and refrain as the same bucket (equivalence)", () => {
    // Primary labels the repeated stanza "Chorus"; sibling labels it "Refrain".
    const primary = [sec("verse", "Verse 1", "v"), sec("chorus", "Chorus", "en chorus")]
    const sibling = [sec("verse", "Erzo 1", "v"), sec("refrain", "Refrain", "tw refrain")]
    const result = pairSections(primary, sibling)
    expect(result[1].paired?.text).toBe("tw refrain")
  })

  it("pairs 'other' kinds only within their own kind", () => {
    const primary = [sec("bridge", "Bridge", "en bridge"), sec("other", "Coda", "en coda")]
    const sibling = [sec("other", "Coda", "tw coda"), sec("bridge", "Bridge", "tw bridge")]
    const result = pairSections(primary, sibling)
    expect(result[0].paired?.text).toBe("tw bridge")
    expect(result[1].paired?.text).toBe("tw coda")
  })

  it("yields a null tail when the sibling has fewer of a bucket (mismatch)", () => {
    const primary = [
      sec("verse", "Verse 1", "v1"),
      sec("verse", "Verse 2", "v2"),
      sec("verse", "Verse 3", "v3"),
    ]
    const sibling = [sec("verse", "Erzo 1", "tw v1")]
    const result = pairSections(primary, sibling)
    expect(result.map((r) => r.paired?.text ?? null)).toEqual(["tw v1", null, null])
  })

  it("returns all-null pairs when the sibling is empty", () => {
    const primary = [sec("verse", "Verse 1"), sec("chorus", "Chorus")]
    const result = pairSections(primary, [])
    expect(result).toHaveLength(2)
    expect(result.every((r) => r.paired === null)).toBe(true)
  })

  it("preserves primary order and length (invariant)", () => {
    const primary = [
      sec("chorus", "Chorus", "c"),
      sec("verse", "Verse 1", "v1"),
      sec("bridge", "Bridge", "b"),
      sec("verse", "Verse 2", "v2"),
    ]
    const sibling = [sec("verse", "v", "sv"), sec("chorus", "c", "sc")]
    const result = pairSections(primary, sibling)
    expect(result).toHaveLength(primary.length)
    // Primary references are returned untouched, in order.
    expect(result.map((r) => r.primary)).toEqual(primary)
  })

  it("does not consume a sibling section twice", () => {
    // Two primary choruses and one sibling chorus. The second chorus gets
    // null and doesn't reuse the first.
    const primary = [sec("chorus", "Chorus", "c1"), sec("chorus", "Chorus", "c2")]
    const sibling = [sec("chorus", "Refrain", "tw c")]
    const result = pairSections(primary, sibling)
    expect(result[0].paired?.text).toBe("tw c")
    expect(result[1].paired).toBeNull()
  })

  it("returns an empty array for an empty primary", () => {
    expect(pairSections([], [sec("verse", "v")])).toEqual([])
  })
})

describe("bilingualRenderData", () => {
  const verse = sec("verse", "Verse 1", "English words")
  const twiVerse = sec("verse", "Erzo 1", "Twi words")

  it("mode 'primary' equals sectionToRenderData (ignores the pair)", () => {
    const expected = sectionToRenderData(SONG, verse)
    expect(bilingualRenderData(SONG, verse, "primary", twiVerse)).toEqual(expected)
    expect(bilingualRenderData(SONG, verse, "primary", null)).toEqual(expected)
  })

  it("mode 'secondary' swaps in sibling text but keeps the original reference", () => {
    const result = bilingualRenderData(SONG, verse, "secondary", twiVerse)
    expect(result.segments).toEqual([{ text: "Twi words" }])
    // Reference still describes the open song (numbers shared across family).
    expect(result.reference).toBe("Amazing Grace · #42 · Verse 1")
    expect(result.secondary).toBeUndefined()
  })

  it("mode 'secondary' falls back to primary text when there is no pair", () => {
    const result = bilingualRenderData(SONG, verse, "secondary", null)
    expect(result.segments).toEqual([{ text: "English words" }])
    expect(result.reference).toBe("Amazing Grace · #42 · Verse 1")
  })

  it("mode 'both' renders primary text plus a muted secondary block with the sibling label", () => {
    const result = bilingualRenderData(SONG, verse, "both", twiVerse)
    expect(result.segments).toEqual([{ text: "English words" }])
    expect(result.reference).toBe("Amazing Grace · #42 · Verse 1")
    expect(result.secondary).toEqual({
      segments: [{ text: "Twi words" }],
      label: "Erzo 1",
    })
  })

  it("mode 'both' degrades to primary-only when there is no pair", () => {
    const result = bilingualRenderData(SONG, verse, "both", null)
    expect(result.segments).toEqual([{ text: "English words" }])
    expect(result.secondary).toBeUndefined()
  })

  it("omits the number from the reference when the song has none (every mode)", () => {
    const numberless: SongSummary = { ...SONG, number: null }
    const modes: HymnDisplayMode[] = ["primary", "secondary", "both"]
    for (const mode of modes) {
      const result = bilingualRenderData(numberless, verse, mode, twiVerse)
      expect(result.reference).toBe("Amazing Grace · Verse 1")
    }
  })
})
