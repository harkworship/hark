import { describe, expect, it, vi } from "vitest"
import type { Book, Verse } from "@/types/bible"
import { LONG_VERSE_WORDS, fillVerses, splitVerse, type GetChapter } from "./verse"
import type { BuilderPlan, BuilderSlide } from "./plan"

const book = (n: number, name: string, abbreviation: string): Book => ({
  id: n,
  translation_id: 1,
  book_number: n,
  name,
  abbreviation,
  testament: n < 40 ? "OT" : "NT",
  chapters: 50,
})

const BOOKS = [
  book(43, "John", "Jn"),
  book(46, "1 Corinthians", "1 Cor"),
  book(1, "Genesis", "Gen"),
  book(19, "Psalms", "Ps"),
]

const verseRow = (b: Book, chapter: number, verse: number, text: string): Verse => ({
  id: chapter * 1000 + verse,
  translation_id: 1,
  book_number: b.book_number,
  book_name: b.name,
  book_abbreviation: b.abbreviation,
  chapter,
  verse,
  text,
})

/** A stub Bible: John 3:16 to 18 exist, nothing else does. */
const getChapter: GetChapter = async (n, c) =>
  n === 43 && c === 3 ? [16, 17, 18].map((v) => verseRow(BOOKS[0], 3, v, ` Verse ${v}. `)) : []

const slide = (over: Partial<BuilderSlide>): BuilderSlide => ({
  role: "scripture",
  title: "",
  sub: "",
  kicker: "",
  lyric: "",
  reference: "",
  what: "",
  when: "",
  where: "",
  picture: "",
  notes: "",
  ...over,
})
const plan = (...slides: BuilderSlide[]): BuilderPlan => ({ kit: "linocut", series: "", slides })
const deps = (g: GetChapter = getChapter) => ({ books: BOOKS, translation: "KJV", getChapter: g })

describe("fillVerses", () => {
  it("fills a good reference from the Bible and gives it in the Bible's own form", async () => {
    const r = await fillVerses(plan(slide({}), slide({ reference: "John 3:16" })), deps())
    expect(r.missing).toEqual([])
    expect(r.verses[1]).toEqual([{ text: "Verse 16.", reference: "John 3:16" }])
    expect(r.verses[0]).toBeUndefined()
  })

  it("makes one entry per verse for a range, each with its own reference, and reads shorthand names", async () => {
    const r = await fillVerses(plan(slide({ reference: "Jn 3:16-18" })), deps())
    expect(r.verses[0]).toEqual([
      { text: "Verse 16.", reference: "John 3:16" },
      { text: "Verse 17.", reference: "John 3:17" },
      { text: "Verse 18.", reference: "John 3:18" },
    ])
  })

  it("reads a singular book name and an en dash and formats Psalm consistently across title and scripture slides", async () => {
    const psalm: GetChapter = async (n, c) =>
      n === 19 && c === 19 ? [1, 2].map((v) => verseRow(BOOKS[3], 19, v, `Psalm ${v}.`)) : []
    const r = await fillVerses(
      plan(
        slide({ role: "title", title: "The Heavens", reference: "Ps 19:1-2" }),
        slide({ reference: "Psalm 19:1" }),
        slide({ reference: "Psalm 19:1–2" }),
      ),
      deps(psalm),
    )
    expect(r.missing).toEqual([])
    expect(r.refs?.[0]).toBe("Psalm 19:1–2")
    expect(r.verses[1]).toEqual([{ text: "Psalm 1.", reference: "Psalm 19:1" }])
    expect(r.verses[2].map((v) => v.reference)).toEqual(["Psalm 19:1", "Psalm 19:2"])
  })

  it("keeps available verses and tells the operator which passage is incomplete", async () => {
    const r = await fillVerses(plan(slide({ reference: "John 3:17-20" })), deps())
    expect(r.verses[0].map((v) => v.text)).toEqual(["Verse 17.", "Verse 18."])
    expect(r.missing[0]).toContain("John 3:17-20")
    expect(r.missing[0]).toContain("2 of 4")
  })

  it("leaves a reference that isn't in the translation, and says so", async () => {
    const r = await fillVerses(plan(slide({ reference: "John 3:99" })), deps())
    expect(r.verses).toEqual({})
    expect(r.missing).toEqual([
      "Hark couldn't find John 3:99 in the KJV, so that slide shows only the reference.",
    ])
  })

  it("leaves a reference that doesn't parse, a book Hark lacks, and a whole chapter", async () => {
    const r = await fillVerses(
      plan(
        slide({ reference: "the love chapter" }),
        slide({ reference: "Tobit 1:1" }),
        slide({ reference: "John 3" }),
      ),
      deps(),
    )
    expect(r.verses).toEqual({})
    expect(r.missing).toHaveLength(3)
    expect(r.missing[2]).toBe("John 3 is a whole chapter, so that slide shows only the reference.")
  })

  it("distinguishes a Bible read error from a missing reference", async () => {
    const boom: GetChapter = () => Promise.reject(new Error("database locked"))
    const r = await fillVerses(plan(slide({ reference: "John 3:16" })), deps(boom))
    expect(r.verses).toEqual({})
    expect(r.missing[0]).toContain("couldn't read")
  })

  it("includes the entire requested passage beyond twelve verses", async () => {
    const many = vi.fn(async () =>
      Array.from({ length: 31 }, (_, i) => verseRow(BOOKS[2], 1, i + 1, `v${i + 1}`)),
    )
    const r = await fillVerses(plan(slide({ reference: "Genesis 1:1-31" })), deps(many))
    expect(many).toHaveBeenCalledTimes(1)
    expect(r.verses[0]).toHaveLength(31)
    expect(r.verses[0][30].reference).toBe("Genesis 1:31")
    expect(r.missing).toEqual([])
  })

  it("only looks up scripture slides that have a reference", async () => {
    const spy = vi.fn(getChapter)
    await fillVerses(
      plan(
        slide({ role: "point", reference: "John 3:16" }),
        slide({ role: "scripture", reference: "" }),
        slide({ role: "title", title: "Hello" }),
      ),
      deps(spy),
    )
    expect(spy).not.toHaveBeenCalled()
  })

  it("cuts a long verse into parts that carry the same reference", async () => {
    const long = Array.from({ length: 70 }, (_, i) => `w${i}`).join(" ")
    const g: GetChapter = async (_n, c) => [verseRow(BOOKS[0], c, 16, `${long}.`)]
    const r = await fillVerses(plan(slide({ reference: "John 3:16" })), deps(g))
    expect(r.verses[0].length).toBeGreaterThan(1)
    expect(new Set(r.verses[0].map((p) => p.reference))).toEqual(new Set(["John 3:16"]))
  })
})

describe("splitVerse", () => {
  const words = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => `w${from + i}`).join(" ")

  it("leaves a short verse whole", () => {
    expect(splitVerse("For God so loved the world.")).toEqual(["For God so loved the world."])
  })

  it("never returns a part over the limit, and keeps every word in order", () => {
    const text = `${words(45)}. ${words(45, 45)}, ${words(30, 90)}.`
    const parts = splitVerse(text)
    expect(parts.length).toBeGreaterThan(2)
    for (const p of parts) expect(p.split(/\s+/).length).toBeLessThanOrEqual(LONG_VERSE_WORDS)
    expect(parts.join(" ").split(/\s+/)).toEqual(text.split(/\s+/))
  })

  it("prefers the sentence end near the middle", () => {
    const text = `${words(30)}. ${words(30, 30)}.`
    expect(splitVerse(text)).toEqual([`${words(30)}.`, `${words(30, 30)}.`])
  })
})
