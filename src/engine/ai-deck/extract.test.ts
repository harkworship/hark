import { describe, expect, it } from "vitest"
import { describe as describePieces, extract, pictureRefs, type ParagraphPiece } from "./extract"
import { deck, image, slide } from "./look-test-helpers"
import { messyDeck, numbersDeck, photoDeck, sermonDeck } from "./test-decks"

const paras = (d: ReturnType<typeof extract>) =>
  d.pieces.filter((p): p is ParagraphPiece => p.kind === "paragraph")
const words = (p: ParagraphPiece) => p.runs.map((r) => r.text).join("")

describe("extract", () => {
  it("leaves out a card hidden under a picture, but not a photo under a PNG that may be a frame", () => {
    const box = { x: 1000, y: 100, w: 800, h: 880 }
    const ex = extract(
      deck([
        slide("a", [
          image("card", { ...box, src: "deck-media/aaaaaaaaaaaaaaaa.png", zIndex: 1 }),
          image("shot", { ...box, src: "deck-media/bbbbbbbbbbbbbbbb.webp", zIndex: 2 }),
        ]),
        slide("b", [
          image("photo", { ...box, src: "deck-media/cccccccccccccccc.jpg", zIndex: 1 }),
          image("frame", { ...box, src: "deck-media/dddddddddddddddd.png", zIndex: 2 }),
        ]),
      ]),
    )
    const pics = ex.pieces.flatMap((p) => (p.kind === "picture" ? [p.element.id] : []))
    expect(pics).toEqual(["shot", "photo", "frame"])
  })

  it("numbers paragraphs in the order they read, with their source slide and role", () => {
    const ex = extract(sermonDeck())
    const ps = paras(ex)
    expect(ps.map((p) => p.id)).toEqual(ps.map((_, i) => `P${i + 1}`))
    expect(ps.slice(0, 3).map((p) => [words(p), p.slide, p.role])).toEqual([
      ["Why We Give", 1, "title"],
      ["Pastor Dana", 1, "subtitle"],
      ["Three reasons", 2, "title"],
    ])
    // The slide's own order is the reading order, not the order the file lists boxes in.
    expect(ps.filter((p) => p.slide === 2).map(words)).toEqual([
      "Three reasons",
      "We were given much",
      "Giving frees us",
      "It starts at home",
      "God loves a cheerful giver",
    ])
    expect(ps.find((p) => words(p) === "It starts at home")?.level).toBe(1)
  })

  it("skips decoration, footers, slide numbers, dates, empty text, lines, plain shapes and ornaments", () => {
    const ex = extract(messyDeck())
    const all = paras(ex).map(words)
    expect(all).toContain("Welcome")
    expect(all).toContain("Shape text")
    expect(all).not.toContain("   ")
    expect(all).not.toContain("?")
    expect(all).not.toContain("Nov 2026")
    // Icons and thin bars are decoration too. The messy deck has one of each and no other picture.
    expect(ex.pieces.filter((p) => p.kind === "picture")).toEqual([])
    expect(
      extract(sermonDeck()).pieces.map((p) => p.kind === "paragraph" && words(p)),
    ).not.toContain("Grace Church")
    // No piece for the decor shape, the plain shape or the line.
    expect(ex.pieces.every((p) => p.kind === "paragraph")).toBe(true)
  })

  it("sets hidden slides aside and leaves them out of the numbering", () => {
    const ex = extract(messyDeck())
    expect(ex.hidden.map((s) => s.id)).toEqual(["d2"])
    expect(ex.shown).toBe(3)
    expect(paras(ex).map(words)).not.toContain("Secret slide")
    // Slide numbers still count the hidden slide: "Plans" is the 3rd slide of the source deck.
    expect(paras(ex).find((p) => words(p) === "Plans")?.slide).toBe(3)
    expect(ex.notes.map((n) => n.paragraphs)).toEqual([["Say the dates."]])
  })

  it("keeps bold, italic, underline and links on the runs, and loses colour, size and font", () => {
    const ex = extract(messyDeck())
    const rich = paras(ex).find((p) => words(p).startsWith("Bold"))!
    expect(rich.runs).toEqual([
      { text: "Bold ", bold: true },
      { text: "italic ", italic: true },
      { text: "link", underline: true, link: { slide: 2 } },
      { text: " web", link: { url: "https://example.org" } },
    ])
    expect(JSON.stringify(rich.runs)).not.toMatch(/color|fontSize|fontFamily|Papyrus|ff0000/)
  })

  it("drops bold and italic from titles, since the look sets them", () => {
    const ex = extract(sermonDeck())
    const first = paras(ex)[0]
    expect(first.role).toBe("title")
    expect(first.runs.every((r) => !r.bold && !r.italic)).toBe(true)
  })

  it("lists pictures, videos, tables and charts with ids of their own", () => {
    const ex = extract(photoDeck())
    const pics = ex.pieces.filter((p) => p.kind === "picture")
    expect(pics.map((p) => p.id)).toEqual(["I1", "I2", "I3", "I4"])
    expect(pics.map((p) => p.kind === "picture" && p.media)).toEqual([
      "image",
      "image",
      "video",
      "image",
    ])
    expect(pics[0].kind === "picture" && pics[0].fullSlide).toBe(true)
    expect(pics[1].kind === "picture" && pics[1].fullSlide).toBe(false)
    expect(pics[2].kind === "picture" && pics[2].src).toBe("deck-media/clip0000000000000.mp4")

    const nums = extract(numbersDeck())
    expect(nums.pieces.filter((p) => p.kind === "table").map((p) => p.id)).toEqual(["T1", "T2"])
    expect(nums.pieces.filter((p) => p.kind === "chart").map((p) => p.id)).toEqual(["C1"])
  })

  it("makes one note per source slide, numbered, with its paragraphs", () => {
    const ex = extract(sermonDeck())
    expect(ex.notes.map((n) => [n.id, n.slide, n.paragraphs])).toEqual([
      ["N1", 1, ["Welcome everyone.", "Pray first."]],
      ["N2", 3, ["Read slowly."]],
    ])
  })

  it("never changes the deck it reads", () => {
    const d = messyDeck()
    const before = JSON.stringify(d)
    extract(d)
    expect(JSON.stringify(d)).toBe(before)
  })

  it("describes each slide to the model with ids, roles, table rows and chart series", () => {
    const text = describePieces(extract(numbersDeck()))
    expect(text).toContain("Slide 2")
    expect(text).toContain("P2 [title] Budget")
    expect(text).toContain("T1 [table]")
    expect(text).toContain("| Roof | 12000 |")
    expect(text).toContain('C1 [column chart "Growth", series: Giving, Attendance]')
    // The numbers in a chart stay out of the prompt.
    expect(text).not.toMatch(/\b(10|14|18)\b/)
  })

  it("sends only still pictures to be looked at", () => {
    const refs = pictureRefs(extract(photoDeck()))
    expect(refs.map((r) => r.id)).toEqual(["I1", "I2", "I4"])
    expect(refs[0].src).toBe("deck-media/aaaaaaaaaaaaaaaa.jpg")
  })
})
