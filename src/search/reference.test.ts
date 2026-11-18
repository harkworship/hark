import { describe, expect, it } from "vitest"
import type { Book } from "@/types"
import {
  bookLabel,
  filterBooks,
  gridMove,
  pickerStep,
  pickLabel,
  rangeLabel,
  readReference,
  referenceText,
  verseTextQuery,
} from "./reference"

const book = (book_number: number, name: string, abbreviation: string, chapters: number): Book => ({
  id: book_number,
  translation_id: 1,
  book_number,
  name,
  abbreviation,
  testament: book_number < 40 ? "OT" : "NT",
  chapters,
})

const BOOKS = [
  book(1, "Genesis", "Gen", 50),
  book(9, "I Samuel", "1Sa", 31),
  book(32, "Jonah", "Jon", 4),
  book(43, "John", "Jhn", 21),
  book(46, "I Corinthians", "1Co", 16),
  book(47, "II Corinthians", "2Co", 13),
  book(62, "I John", "1Jn", 5),
]

const names = (books: Book[]) => books.map((b) => bookLabel(b.name))

describe("bookLabel", () => {
  it("reads roman numerals as digits", () => {
    expect(bookLabel("I Samuel")).toBe("1 Samuel")
    expect(bookLabel("II Corinthians")).toBe("2 Corinthians")
    expect(bookLabel("Isaiah")).toBe("Isaiah")
  })
})

describe("readReference", () => {
  it("takes either numeral style", () => {
    expect(readReference("1 John 3:16", BOOKS)?.book.name).toBe("I John")
    expect(readReference("I Samuel 3", BOOKS)?.book.name).toBe("I Samuel")
  })

  it("takes a book typed by the start of its name", () => {
    expect(readReference("1 cor 13:4", BOOKS)).toMatchObject({
      book: { book_number: 46 },
      startVerse: 4,
    })
    expect(readReference("joh 3:16", BOOKS)?.book.name).toBe("John")
    expect(readReference("2co 5", BOOKS)?.book.name).toBe("II Corinthians")
    expect(readReference("john3:18-16", BOOKS)).toMatchObject({ startVerse: 16, endVerse: 18 })
    expect(readReference("a 1", BOOKS)).toBeNull()
    expect(readReference("amazing grace 108", BOOKS)).toBeNull()
  })

  it("takes an en dash and ignores a trailing colon", () => {
    expect(readReference("John 3:16–18", BOOKS)).toMatchObject({ startVerse: 16, endVerse: 18 })
    expect(readReference("John 3:", BOOKS)).toMatchObject({ chapter: 3, startVerse: undefined })
  })
})

describe("filterBooks", () => {
  it("matches the start of any word", () => {
    expect(names(filterBooks("cor", BOOKS))).toEqual(["1 Corinthians", "2 Corinthians"])
    expect(names(filterBooks("jo", BOOKS))).toEqual(["Jonah", "John", "1 John"])
  })

  it("matches a numbered book typed with a digit", () => {
    expect(names(filterBooks("1 j", BOOKS))).toEqual(["1 John"])
    expect(names(filterBooks("1j", BOOKS))).toEqual(["1 John"])
  })
})

describe("pickerStep", () => {
  it("shows every book for an empty field", () => {
    expect(pickerStep("  ", BOOKS)).toEqual({ kind: "books", books: BOOKS })
  })

  it("opens the chapters for a whole book name", () => {
    expect(pickerStep("john ", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { book_number: 43 },
    })
    expect(pickerStep("1 samuel", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { book_number: 9 },
    })
  })

  it("opens the verses once a chapter is typed", () => {
    expect(pickerStep("John 3", BOOKS)).toMatchObject({
      kind: "verses",
      chapter: 3,
      from: undefined,
    })
    expect(pickerStep("John 3:16-18", BOOKS)).toMatchObject({ from: 16, to: 18 })
  })

  it("filters the books while a name is half typed", () => {
    const step = pickerStep("gen", BOOKS)
    expect(step.kind === "books" && names(step.books)).toEqual(["Genesis"])
  })

  it("opens the only match once a space follows the name", () => {
    expect(pickerStep("sam ", BOOKS)).toMatchObject({
      kind: "chapters",
      book: { name: "I Samuel" },
    })
    expect(pickerStep("jo ", BOOKS).kind).toBe("books")
  })
})

describe("labels", () => {
  const john = BOOKS[3]!
  it("writes the field text for each step", () => {
    expect(referenceText(BOOKS[1]!)).toBe("1 Samuel ")
    expect(referenceText(john, 3)).toBe("John 3")
    expect(referenceText(john, 3, 16)).toBe("John 3:16")
    expect(referenceText(john, 3, 18, 16)).toBe("John 3:16-18")
  })

  it("names a pick and a range", () => {
    expect(pickLabel(john, 3, 16, 16)).toBe("John 3:16")
    expect(pickLabel(john, 3, 16, 18)).toBe("John 3:16–18")
    expect(rangeLabel(16, 16)).toBe("Verse 16")
    expect(rangeLabel(16, 18)).toBe("Verses 16–18")
  })
})

describe("gridMove", () => {
  // Two sections of 10 and 4 tiles, 7 to a row:
  //   0 1 2 3 4 5 6
  //   7 8 9
  //   10 11 12 13
  const SECTIONS = [10, 4]

  it("runs left and right through the tiles in order", () => {
    expect(gridMove(6, SECTIONS, 7, "ArrowRight")).toBe(7)
    expect(gridMove(0, SECTIONS, 7, "ArrowLeft")).toBe(0)
    expect(gridMove(13, SECTIONS, 7, "ArrowRight")).toBe(13)
  })

  it("keeps the column going up and down, across sections", () => {
    expect(gridMove(2, SECTIONS, 7, "ArrowDown")).toBe(9)
    expect(gridMove(5, SECTIONS, 7, "ArrowDown")).toBe(9)
    expect(gridMove(9, SECTIONS, 7, "ArrowDown")).toBe(12)
    expect(gridMove(12, SECTIONS, 7, "ArrowUp")).toBe(9)
    expect(gridMove(3, SECTIONS, 7, "ArrowUp")).toBe(3)
  })

  it("jumps to the ends and ignores other keys", () => {
    expect(gridMove(5, SECTIONS, 7, "Home")).toBe(0)
    expect(gridMove(5, SECTIONS, 7, "End")).toBe(13)
    expect(gridMove(5, SECTIONS, 7, "a")).toBeNull()
    expect(gridMove(0, [], 7, "ArrowDown")).toBeNull()
  })
})

describe("verseTextQuery", () => {
  it("quotes each word and makes the last a prefix", () => {
    expect(verseTextQuery(`God's "love`)).toBe(`"god" "s" "love"*`)
    expect(verseTextQuery("  ")).toBe("")
  })
})
