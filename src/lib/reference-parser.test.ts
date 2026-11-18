import { describe, expect, it } from "vitest"
import { formatPassageReference, parseReference } from "./reference-parser"
import type { Book, Verse } from "@/types/bible"

function v(verse: number, over: Partial<Verse> = {}): Verse {
  return {
    id: verse,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: 3,
    verse,
    text: `text ${verse}`,
    ...over,
  }
}

const BOOKS: Book[] = [
  {
    id: 43,
    translation_id: 1,
    book_number: 43,
    name: "John",
    abbreviation: "Jn",
    testament: "NT",
    chapters: 21,
  },
  {
    id: 1,
    translation_id: 1,
    book_number: 1,
    name: "Genesis",
    abbreviation: "Gen",
    testament: "OT",
    chapters: 50,
  },
  {
    id: 62,
    translation_id: 1,
    book_number: 62,
    name: "1 John",
    abbreviation: "1Jn",
    testament: "NT",
    chapters: 5,
  },
  {
    id: 19,
    translation_id: 1,
    book_number: 19,
    name: "Psalms",
    abbreviation: "Ps",
    testament: "OT",
    chapters: 150,
  },
]

describe("formatPassageReference", () => {
  it("formats a single verse", () => {
    expect(formatPassageReference([v(16)])).toBe("John 3:16")
  })

  it("collapses a contiguous run into an en-dash range", () => {
    expect(formatPassageReference([v(16), v(17), v(18)])).toBe("John 3:16–18")
  })

  it("joins discontiguous verses with commas", () => {
    expect(formatPassageReference([v(16), v(18), v(20)])).toBe("John 3:16, 18, 20")
  })

  it("collapses runs inside a mixed selection", () => {
    expect(formatPassageReference([v(16), v(17), v(18), v(20)])).toBe("John 3:16–18, 20")
  })

  it("sorts out-of-order verses before formatting", () => {
    expect(formatPassageReference([v(20), v(16), v(18), v(17)])).toBe("John 3:16–18, 20")
  })

  it("returns an empty string for no verses", () => {
    expect(formatPassageReference([])).toBe("")
  })
})

describe("parseReference", () => {
  it("parses Book C:V into a single-verse range", () => {
    expect(parseReference("John 3:16", BOOKS)).toEqual({
      book: BOOKS[0],
      chapter: 3,
      startVerse: 16,
      endVerse: 16,
    })
  })

  it("parses a verse range Book C:V-V", () => {
    expect(parseReference("John 3:16-21", BOOKS)).toEqual({
      book: BOOKS[0],
      chapter: 3,
      startVerse: 16,
      endVerse: 21,
    })
  })

  it("parses a whole chapter Book C (no verses)", () => {
    expect(parseReference("Genesis 1", BOOKS)).toEqual({
      book: BOOKS[1],
      chapter: 1,
      startVerse: undefined,
      endVerse: undefined,
    })
  })

  it("matches by abbreviation", () => {
    expect(parseReference("Jn 3:16", BOOKS)?.book.book_number).toBe(43)
  })

  it("matches numbered books like 1 John", () => {
    expect(parseReference("1 John 4:8", BOOKS)?.book.book_number).toBe(62)
  })

  it("is case-insensitive and tolerates extra whitespace", () => {
    expect(parseReference("  psalms  23 : 1 ", BOOKS)?.book.book_number).toBe(19)
  })

  it("normalizes a reversed range", () => {
    expect(parseReference("John 3:21-16", BOOKS)).toMatchObject({ startVerse: 16, endVerse: 21 })
  })

  it("returns null for an unknown book", () => {
    expect(parseReference("Hesperus 3:16", BOOKS)).toBeNull()
  })

  it("returns null for junk", () => {
    expect(parseReference("asdf", BOOKS)).toBeNull()
  })

  it("returns null for an empty query", () => {
    expect(parseReference("   ", BOOKS)).toBeNull()
  })
})
