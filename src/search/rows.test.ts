import { describe, expect, it } from "vitest"
import type { MediaItem, Presentation } from "@/types"
import { BOOKS, GRACE_HIT, verse } from "./fixtures"
import { answerKey, buildRows, countLabel, type RowSources } from "./rows"

const media = [
  "Welcome loop",
  "Offering",
  "Announcements",
  "Baptism",
  "Choir",
  "Welcome still",
].map((name, i) => ({ id: `m${i}`, name, kind: "image" }) as MediaItem)
const decks = [{ id: "d1", title: "Welcome slides", slides: [] }] as unknown as Presentation[]

function rows(over: Partial<RowSources>) {
  return buildRows({
    query: "",
    scope: "all",
    books: BOOKS,
    songs: [],
    verses: [],
    media,
    decks,
    translationId: 1,
    answered: answerKey(over.scope ?? "all", over.query ?? "", 1),
    ...over,
  })
}
const kinds = (r: ReturnType<typeof rows>) => r.map((x) => x.kind)

describe("buildRows", () => {
  it("offers the Bible picker on an empty All", () => {
    expect(kinds(rows({}))).toEqual(["picker"])
  })

  it("puts a typed reference first, then hymns and verses", () => {
    const r = rows({ query: "1 cor 13:4", songs: [GRACE_HIT], verses: [verse(43, 3, 16)] })
    expect(kinds(r)).toEqual(["reference", "song", "verse"])
    expect(r[0]!.kind === "reference" && r[0].label).toBe("1 Corinthians 13:4")
  })

  it("keeps each kind to a few lines in All", () => {
    const r = rows({ query: "e" })
    expect(r.filter((x) => x.kind === "media")).toHaveLength(4)
    expect(r.filter((x) => x.kind === "deck")).toHaveLength(1)
    expect(kinds(rows({ query: "welcome" }))).toEqual(["media", "media", "deck"])
  })

  describe("puts the closest name on top", () => {
    const vow = { ...GRACE_HIT, id: 648, number: 648, title: "I Vow to Thee, My Country" }
    const named = (names: string[]) =>
      names.map((title, i) => ({ id: `d${i}`, title, slides: [] })) as unknown as Presentation[]
    const pictures = (names: string[]) =>
      names.map((name, i) => ({ id: `m${i}`, name, kind: "image" })) as MediaItem[]
    const names = (r: ReturnType<typeof rows>) =>
      r.map((x) =>
        x.kind === "song"
          ? x.hit.title
          : x.kind === "deck"
            ? x.deck.title
            : x.kind === "media"
              ? x.item.name
              : x.kind,
      )

    it("shows a deck typed by its exact name above songs and verses that only hold the words", () => {
      const r = rows({
        query: "test service",
        songs: [vow],
        verses: [verse(43, 3, 16)],
        media: pictures(["Our test service loop", "Test service backdrop"]),
        decks: named(["Last test service", "Test Service"]),
      })
      expect(names(r)).toEqual([
        "Test Service",
        "Test service backdrop",
        vow.title,
        "verse",
        "Our test service loop",
        "Last test service",
      ])
    })

    it("keeps an exact name that comes after more loose ones than All has room for", () => {
      const loose = ["Pre-welcome", "A welcome", "The welcome", "Big welcome", "Old welcome"]
      const all = rows({ query: "welcome", media: [], decks: named([...loose, "Welcome"]) })
      expect(names(all)).toEqual(["Welcome", ...loose.slice(0, 3)])
      const slides = { scope: "slides", query: "welcome" } as const
      expect(names(rows({ ...slides, decks: named([...loose, "Welcome"]) }))[0]).toBe("Welcome")
    })

    it("counts a hymn's number as its name, and leaves a typed reference on top", () => {
      const decks = named(["108 days of prayer", "John 3"])
      const hymn = rows({ query: "108", songs: [vow, GRACE_HIT], media: [], decks })
      expect(names(hymn)).toEqual([GRACE_HIT.title, "108 days of prayer", vow.title])
      expect(names(rows({ query: "john 3", media: [], decks }))).toEqual(["reference", "John 3"])
    })
  })

  it("lists the whole library in Media and Slides with an empty field", () => {
    expect(rows({ scope: "media" })).toHaveLength(6)
    expect(kinds(rows({ scope: "slides" }))).toEqual(["deck"])
  })

  it("leaves other kinds out of a narrow scope", () => {
    const r = rows({
      scope: "songs",
      query: "john 3",
      songs: [GRACE_HIT],
      verses: [verse(43, 3, 16)],
    })
    expect(kinds(r)).toEqual(["song"])
    expect(kinds(rows({ scope: "bible", query: "john 3" }))).toEqual(["reference", "picker"])
  })

  it("leaves out songs and verses that answer an older text", () => {
    const r = rows({
      query: "235",
      songs: [GRACE_HIT],
      verses: [verse(43, 3, 16)],
      answered: answerKey("all", "amazing", 1),
    })
    expect(kinds(r)).toEqual([])
    expect(
      kinds(rows({ query: "235 ", songs: [GRACE_HIT], answered: answerKey("all", "235", 1) })),
    ).toEqual(["song"])
  })

  it("counts results without the picker line", () => {
    expect(countLabel("bible", rows({ scope: "bible", query: "john 3" }))).toBe("1 verse")
    expect(countLabel("songs", [])).toBe("0 songs")
  })
})
