import { describe, it, expect } from "vitest"
import { soundMedia } from "@/lib/sound-background"
import { isScheduleItem, migrateScheduleItems } from "@/stores/schedule-store"
import type { ScriptureScheduleItem, SongScheduleItem } from "@/types"

const verse = (v: number) => ({
  book_number: 43,
  book_name: "John",
  chapter: 3,
  verse: v,
  text: `verse ${v}`,
})

describe("migrateScheduleItems", () => {
  it("upgrades a legacy single-verse scripture item to a verses array", () => {
    const legacy = {
      id: "a",
      kind: "scripture",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      verse: verse(16),
      reference: "John 3:16",
    }
    const [out] = migrateScheduleItems([legacy]) as ScriptureScheduleItem[]
    expect(Array.isArray(out.verses)).toBe(true)
    expect(out.verses.map((v) => v.verse)).toEqual([16])
    expect((out as unknown as Record<string, unknown>).verse).toBeUndefined()
    expect(out.reference).toBe("John 3:16")
  })

  it("defaults to an empty verses array when a scripture item has neither field", () => {
    const broken = { id: "b", kind: "scripture", source: "manual", confidence: 1, addedAt: 0 }
    const [out] = migrateScheduleItems([broken]) as ScriptureScheduleItem[]
    expect(out.verses).toEqual([])
  })

  it("leaves current-shape scripture items untouched", () => {
    const current = {
      id: "c",
      kind: "scripture",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      verses: [verse(1), verse(2)],
      reference: "John 3:1-2",
    }
    const [out] = migrateScheduleItems([current]) as ScriptureScheduleItem[]
    expect(out.verses.map((v) => v.verse)).toEqual([1, 2])
  })

  it("passes non-scripture items through unchanged", () => {
    const media = {
      id: "m",
      kind: "media",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      media: { id: "x" },
    }
    const out = migrateScheduleItems([media])
    expect(out[0]).toBe(media)
  })
})

describe("migrateScheduleItems hymnal back-fill", () => {
  it("back-fills hymnalSlug with 'sda' on a legacy song item that lacks the field", () => {
    const legacy = {
      id: "s1",
      kind: "song",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      songId: 42,
      number: 42,
      title: "All Hail the Power",
      sections: [],
    }
    const [out] = migrateScheduleItems([legacy]) as SongScheduleItem[]
    expect(out.hymnalSlug).toBe("sda")
    // Original fields are preserved
    expect(out.songId).toBe(42)
    expect(out.title).toBe("All Hail the Power")
  })

  it("leaves a modern song item with a non-sda hymnalSlug untouched", () => {
    const modern = {
      id: "s2",
      kind: "song",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      songId: 7,
      hymnalSlug: "user-x",
      number: 7,
      title: "Custom Hymn",
      sections: [],
    }
    const [out] = migrateScheduleItems([modern]) as SongScheduleItem[]
    expect(out.hymnalSlug).toBe("user-x")
  })

  it("leaves a modern song item that already has hymnalSlug 'sda' untouched (no clone)", () => {
    const modern = {
      id: "s3",
      kind: "song",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      songId: 1,
      hymnalSlug: "sda",
      number: 1,
      title: "A Mighty Fortress",
      sections: [],
    }
    const [out] = migrateScheduleItems([modern])
    // An existing sda item passes through as the same reference
    expect((out as SongScheduleItem).hymnalSlug).toBe("sda")
  })

  it("leaves a song item without the bilingual fields untouched (no migration branch for them)", () => {
    // A modern monolingual song item: has hymnalSlug, lacks displayMode/
    // pairedSections/pairedLabel. Those fields are optional (absent ⇒ "primary"),
    // so migration must not add or alter them. The item passes through as-is.
    const monolingual = {
      id: "s4",
      kind: "song",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      songId: 12,
      hymnalSlug: "sda",
      number: 12,
      title: "Holy, Holy, Holy",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "x" }],
    }
    const [out] = migrateScheduleItems([monolingual]) as SongScheduleItem[]
    expect(out).toBe(monolingual) // same reference, no re-wrap
    const rec = out as unknown as Record<string, unknown>
    expect(rec.displayMode).toBeUndefined()
    expect(rec.pairedSections).toBeUndefined()
    expect(rec.pairedLabel).toBeUndefined()
  })

  it("does not affect non-song items in the same array", () => {
    const scripture = {
      id: "sc1",
      kind: "scripture",
      source: "manual",
      confidence: 1,
      addedAt: 0,
      verses: [{ book_number: 1, chapter: 1, verse: 1, text: "In the beginning" }],
      reference: "Gen 1:1",
    }
    const [out] = migrateScheduleItems([scripture]) as ScriptureScheduleItem[]
    expect(out.kind).toBe("scripture")
    expect((out as unknown as Record<string, unknown>).hymnalSlug).toBeUndefined()
  })
})

describe("isScheduleItem", () => {
  const base = { id: "x", source: "manual", confidence: 1, addedAt: 0 }
  const picture = { id: "p", kind: "image", src: "asset://bg.png", name: "bg.png" }
  const passage = { ...base, kind: "scripture", verses: [verse(1)], reference: "John 3:1" }
  const section = { position: 0, label: "Verse 1", kind: "verse", text: "a" }
  const song = { ...base, kind: "song", title: "A", sections: [section] }
  const background = { type: "solid", color: "#000000" }
  const deck = {
    slides: [{ id: "s", background, elements: [] }],
    master: { background, elements: [] },
  }

  it("accepts each kind with the fields the panel reads", () => {
    expect(isScheduleItem(passage)).toBe(true)
    expect(isScheduleItem(song)).toBe(true)
    expect(isScheduleItem({ ...base, kind: "media", media: picture })).toBe(true)
    expect(isScheduleItem({ ...base, kind: "presentation", title: "P", ...deck })).toBe(true)
  })

  it("keeps a sound background, which has no file", () => {
    expect(isScheduleItem({ ...base, kind: "media", media: soundMedia() })).toBe(true)
    expect(isScheduleItem({ ...base, kind: "media", media: { ...picture, src: "" } })).toBe(false)
  })

  it("rejects a passage with no words to show or nothing to call it", () => {
    expect(isScheduleItem({ ...passage, verses: [] })).toBe(false)
    expect(isScheduleItem({ ...passage, reference: undefined })).toBe(false)
    expect(isScheduleItem({ ...passage, reference: " " })).toBe(false)
    // Each page is named after its verses: "undefined 3:1" on the screen.
    const nameless = { ...verse(1), book_name: undefined }
    expect(isScheduleItem({ ...passage, verses: [nameless] })).toBe(false)
  })

  it("rejects a song with no words to show or nothing to call it", () => {
    expect(isScheduleItem({ ...song, sections: [] })).toBe(false)
    expect(isScheduleItem({ ...song, title: "" })).toBe(false)
    // The label is in the line under the words.
    expect(isScheduleItem({ ...song, sections: [{ ...section, label: undefined }] })).toBe(false)
  })

  it("checks the second language of a song", () => {
    const both = { ...song, displayMode: "both" }
    expect(isScheduleItem({ ...both, pairedSections: [section] })).toBe(true)
    expect(isScheduleItem({ ...both, pairedSections: [null] })).toBe(true)
    expect(isScheduleItem({ ...both, pairedSections: [{ label: "Verse 1" }] })).toBe(false)
    expect(isScheduleItem({ ...both, pairedSections: "a" })).toBe(false)
  })

  it("rejects a picture or video with no file", () => {
    expect(isScheduleItem({ ...base, kind: "media", media: { ...picture, src: "" } })).toBe(false)
  })

  it("keeps the rows an older Hark could have saved", () => {
    // From before passages, hymnals and the kept translation.
    const old = migrateScheduleItems([
      { ...base, kind: "scripture", verse: verse(16), reference: "John 3:16" },
      { ...base, kind: "song", songId: 42, number: 42, title: "A", sections: [section] },
    ])
    expect(old.map(isScheduleItem)).toEqual([true, true])
    // A heard verse could be added before its words were read.
    expect(isScheduleItem({ ...passage, verses: [{ ...verse(1), text: "" }] })).toBe(true)
    // A file called " .png" has no name to give its row, and still shows.
    expect(isScheduleItem({ ...base, kind: "media", media: { ...picture, name: " " } })).toBe(true)
    // A deck whose slides are all hidden is saved without them, and its name could be cleared.
    const row = { ...base, kind: "presentation", title: "P", ...deck }
    expect(isScheduleItem({ ...row, slides: [] })).toBe(true)
    expect(isScheduleItem({ ...row, title: "" })).toBe(true)
  })

  it.each(["id", "kind", "src", "name"])("rejects a picture or video without its %s", (field) => {
    const media = { ...picture, [field]: undefined }
    expect(isScheduleItem({ ...base, kind: "media", media })).toBe(false)
  })

  it("rejects a deck the thumbnail or slide view would crash on", () => {
    const item = { ...base, kind: "presentation", title: "P" }
    expect(isScheduleItem({ ...item, ...deck, master: {} })).toBe(false)
    expect(isScheduleItem({ ...item, ...deck, slides: [{ id: "s", elements: [] }] })).toBe(false)
  })

  it("checks each slide and master element by its type", () => {
    const item = { ...base, kind: "presentation", title: "P", ...deck }
    const withElement = (el: unknown) => ({
      ...item,
      slides: [{ id: "s", background, elements: [el] }],
    })
    const text = { id: "e", type: "text", text: "a\nb", list: "bullet" }
    expect(isScheduleItem(withElement(text))).toBe(true)
    expect(isScheduleItem(withElement({ ...text, paragraphs: [{ runs: [{ text: "a" }] }] }))).toBe(
      true,
    )
    expect(isScheduleItem(withElement({ id: "e", type: "image" }))).toBe(true)
    expect(isScheduleItem(withElement({ id: "e", type: "shape", fillGradient: null }))).toBe(true)
    expect(isScheduleItem(withElement({ id: "e", type: "video", path: "/v.mp4" }))).toBe(true)

    // The list view splits `text` by line.
    expect(isScheduleItem(withElement({ ...text, text: undefined }))).toBe(false)
    expect(isScheduleItem(withElement({ ...text, paragraphs: [{ runs: "a" }] }))).toBe(false)
    expect(
      isScheduleItem(withElement({ id: "e", type: "shape", fillGradient: { stops: 1 } })),
    ).toBe(false)
    expect(isScheduleItem(withElement({ id: "e", type: "video", path: 3 }))).toBe(false)
    expect(isScheduleItem(withElement({ id: "e", type: "chart" }))).toBe(false)
    expect(
      isScheduleItem({ ...item, master: { background, elements: [{ ...text, text: 1 }] } }),
    ).toBe(false)
    expect(
      isScheduleItem({ ...item, master: { background, elements: [], textDefaults: "big" } }),
    ).toBe(false)
  })

  it("rejects items the panel would crash on", () => {
    expect(isScheduleItem(null)).toBe(false)
    expect(isScheduleItem({ ...base, kind: "song", title: "A" })).toBe(false)
    expect(isScheduleItem({ ...base, kind: "scripture", verses: [null] })).toBe(false)
    expect(isScheduleItem({ ...base, kind: "media" })).toBe(false)
    expect(isScheduleItem({ ...base, kind: "presentation", title: "P", slides: [] })).toBe(false)
    expect(isScheduleItem({ ...base, kind: "unknown" })).toBe(false)
    expect(isScheduleItem({ ...song, id: undefined })).toBe(false)
  })
})
